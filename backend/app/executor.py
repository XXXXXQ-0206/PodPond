"""Dedicated deployment process for PodPond action previews and approved jobs."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import UTC, datetime
from hmac import compare_digest
import logging
import os
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from kubernetes.client.exceptions import ApiException
from pydantic import BaseModel, ConfigDict, Field

from app.action_routes import RemediationRequest
from app.actions import InClusterScaleExecutorAdapter, ScaleActionExecutor, _from_document, verify_proposal
from app.notifications import WebhookNotifier
from app.notifier import RedisNotifier
from app.policy import ClusterPolicy, load_policy
from app.remediation import InClusterRemediationAdapter
from app.store import Store

logger = logging.getLogger(__name__)


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Annotated[str, Field(pattern=r"^proposal-[a-f0-9]{32}$")]
    threadId: Annotated[str, Field(pattern=r"^[A-Za-z0-9-]{1,64}$")]
    actor: Annotated[str, Field(min_length=1, max_length=256)]
    namespace: Annotated[str, Field(pattern=r"^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$")]
    deployment: Annotated[str, Field(pattern=r"^[a-zA-Z0-9-]{1,64}$")]
    targetUid: Annotated[str, Field(min_length=1, max_length=128)]
    resourceVersion: Annotated[str, Field(min_length=1, max_length=128)]
    currentReplicas: Annotated[int, Field(strict=True, ge=0, le=20)]
    desiredReplicas: Annotated[int, Field(strict=True, ge=1, le=20)]
    createdAt: Annotated[str, Field(min_length=1, max_length=40)]
    expiresAt: Annotated[str, Field(min_length=1, max_length=40)]
    yamlDiff: Annotated[list[dict], Field(max_length=0)]
    digest: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


def _require_preview_token(request: Request) -> None:
    values = request.headers.getlist("authorization")
    expected = request.app.state.token
    if len(values) != 1 or not compare_digest(values[0].encode(), ("Bearer " + expected).encode()):
        raise HTTPException(401, "Executor authentication required")


def create_executor_app(
    *, store=None, adapter=None, remediation_adapter=None, token=None, policy: ClusterPolicy | None = None,
) -> FastAPI:
    active_policy = policy or load_policy()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        shared_token = token if token is not None else os.environ.get("PODPOND_EXECUTOR_SHARED_TOKEN", "")
        if not 32 <= len(shared_token) <= 4096 or not shared_token.isascii() or any(c.isspace() for c in shared_token):
            raise RuntimeError("Invalid executor shared token")
        app.state.token = shared_token
        app.state.policy = active_policy
        app.state.store = store
        app.state.adapter = adapter
        app.state.remediation_adapter = remediation_adapter
        redis_url = os.environ.get("PODPOND_REDIS_URL")
        notifier = RedisNotifier.from_url(redis_url) if store is None and redis_url else None
        worker = None
        try:
            if store is None:
                url = os.environ.get("PODPOND_DATABASE_URL", "")
                if not url.startswith("postgresql+asyncpg://"):
                    raise RuntimeError("Executor requires a PostgreSQL URL")
                app.state.store = Store(url, notifier)
            await app.state.store.open()
            if adapter is None:
                cluster_mode = os.environ.get("PODPOND_EXECUTOR_CLUSTER_MODE", "in_cluster")
                env = os.environ.get("PODPOND_ENVIRONMENT", "production")
                if cluster_mode == "kubeconfig":
                    if env == "production":
                        raise RuntimeError("Production executor requires in-cluster service account access")
                    kubeconfig_path = os.environ.get("PODPOND_KUBECONFIG_PATH")
                    kubeconfig_context = os.environ.get("PODPOND_KUBECONFIG_CONTEXT")
                    if not kubeconfig_path or not kubeconfig_context:
                        raise RuntimeError("Executor kubeconfig mode requires path and context")
                    app.state.adapter = InClusterScaleExecutorAdapter.from_kubeconfig(
                        kubeconfig_path, kubeconfig_context, policy=active_policy,
                    )
                    if remediation_adapter is None:
                        app.state.remediation_adapter = InClusterRemediationAdapter.from_kubeconfig(
                            kubeconfig_path, kubeconfig_context, policy=active_policy,
                        )
                else:
                    app.state.adapter = InClusterScaleExecutorAdapter.from_in_cluster_service_account(policy=active_policy)
                    if remediation_adapter is None:
                        app.state.remediation_adapter = InClusterRemediationAdapter.from_in_cluster_service_account(
                            policy=active_policy,
                        )
            default_webhook = os.environ.get("PODPOND_NOTIFY_WEBHOOK_URL", "").strip()
            env_name = os.environ.get("PODPOND_ENVIRONMENT", "production")
            webhook_notifier = WebhookNotifier(
                app.state.store,
                default_url=default_webhook,
                allow_loopback=env_name != "production",
            )
            runner = ScaleActionExecutor(
                app.state.store, app.state.adapter, app.state.remediation_adapter,
                policy=active_policy, webhook_notifier=webhook_notifier,
            )

            async def run() -> None:
                next_sweep = 0.0
                while True:
                    try:
                        async with asyncio.timeout(125):
                            now = asyncio.get_running_loop().time()
                            if now >= next_sweep:
                                await runner.expire_pending()
                                next_sweep = now + 15
                            if await runner.run_one():
                                continue
                    except Exception as exc:
                        logger.warning("Action executor iteration failed (%s)", type(exc).__name__)
                    await asyncio.sleep(2)

            worker = asyncio.create_task(run())
            yield
        finally:
            if worker is not None:
                worker.cancel()
                await asyncio.gather(worker, return_exceptions=True)
            if adapter is None and app.state.adapter is not None:
                await app.state.adapter.close()
            if remediation_adapter is None and app.state.remediation_adapter is not None:
                await app.state.remediation_adapter.close()
            if "webhook_notifier" in locals():
                await webhook_notifier.close()
            if store is None and app.state.store is not None:
                await app.state.store.close()
            if notifier is not None:
                await notifier.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.policy = active_policy

    @app.get("/health/live")
    async def live() -> dict:
        return {"status": "ok"}

    @app.get("/health/ready")
    async def ready(request: Request) -> JSONResponse:
        try:
            healthy = await request.app.state.store.ready()
        except Exception:
            healthy = False
        return JSONResponse({"status": "ok" if healthy else "unavailable"}, status_code=200 if healthy else 503)

    @app.get("/internal/scale/target", dependencies=[Depends(_require_preview_token)])
    async def target(
        request: Request,
        deployment: Annotated[str | None, Query(pattern=r"^[a-zA-Z0-9-]{1,64}$")] = None,
    ) -> dict:
        policy_obj: ClusterPolicy = request.app.state.policy
        try:
            target_deployment = deployment or policy_obj.default_deployment("scale")
            return asdict(await request.app.state.adapter.get_scale_target(policy_obj.namespace, target_deployment))
        except (ValueError, ApiException, OSError):
            raise HTTPException(503, "Scale target unavailable") from None

    @app.post("/internal/scale/preview", dependencies=[Depends(_require_preview_token)])
    async def preview(payload: PreviewRequest, request: Request) -> dict:
        document = payload.model_dump()
        if (not verify_proposal(document, policy=request.app.state.policy)
                or datetime.now(UTC) >= datetime.fromisoformat(payload.expiresAt)):
            raise HTTPException(409, "Invalid or expired proposal")
        try:
            return {"diff": await request.app.state.adapter.dry_run_scale(_from_document(document))}
        except ValueError:
            raise HTTPException(409, "Scale target changed before dry run") from None
        except ApiException as exc:
            status = 409 if exc.status in {404, 409, 422} else 503
            raise HTTPException(status, "Kubernetes rejected the dry run") from None
        except OSError:
            raise HTTPException(503, "Kubernetes dry run unavailable") from None

    @app.post("/internal/remediation/preview", dependencies=[Depends(_require_preview_token)])
    async def preview_remediation(payload: RemediationRequest, request: Request) -> dict:
        remediation = request.app.state.remediation_adapter
        if remediation is None:
            raise HTTPException(503, "Remediation adapter unavailable")
        try:
            kwargs: dict = {"memory_mib": payload.memoryMiB}
            if payload.deployment is not None:
                kwargs["deployment"] = payload.deployment
            action = await remediation.prepare(payload.kind, **kwargs)
            return {"action": action.document(), "diff": await remediation.dry_run(action)}
        except ValueError:
            raise HTTPException(409, "The target does not satisfy the remediation policy") from None
        except ApiException as exc:
            status = 409 if exc.status in {404, 409, 422} else 503
            raise HTTPException(status, "Kubernetes rejected the dry run") from None
        except OSError:
            raise HTTPException(503, "Kubernetes dry run unavailable") from None

    return app


app = create_executor_app()
