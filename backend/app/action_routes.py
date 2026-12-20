"""Operator approval routes and the narrowly scoped executor preview client."""

from typing import Annotated, Literal
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.actions import (
    DEFAULT_AUTHORIZATION_POLICY,
    ApprovalService,
    AuthorizationMode,
    ScaleProposal,
    ScaleTarget,
    set_authorization_policy,
)
from app.auth import Operator, require_operator
from app.policy import ClusterPolicy, load_policy
from app.remediation import RemediationAction, RemediationKind

router = APIRouter()
ThreadID = Annotated[str, Path(pattern=r"^[A-Za-z0-9-]{1,64}$")]
Authenticated = Annotated[Operator, Depends(require_operator)]


class ExecutorUnavailable(Exception):
    pass


class ExecutorPreviewClient:
    """Uses fixed read and dry-run endpoints of the isolated executor."""

    def __init__(self, base_url: str, token: str, client: httpx.AsyncClient, *, policy: ClusterPolicy | None = None):
        url = urlsplit(base_url)
        if (url.scheme not in {"http", "https"} or not url.hostname or url.username
                or url.password or url.query or url.fragment or url.path not in {"", "/"}):
            raise ValueError("Invalid executor address")
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.client = client
        self._policy = policy or load_policy()

    async def _request(self, path: str, body: dict | None = None) -> dict:
        try:
            response = await self.client.request(
                "GET" if body is None else "POST", self.base_url + path,
                headers={"Authorization": "Bearer " + self.token},
                json=body, follow_redirects=False, timeout=25,
            )
            if response.status_code == 409:
                raise ValueError("Kubernetes target changed before preview")
            response.raise_for_status()
            if len(response.content) > 48 * 1024:
                raise ExecutorUnavailable
            try:
                payload = response.json()
            except ValueError:
                raise ExecutorUnavailable from None
            if not isinstance(payload, dict):
                raise ExecutorUnavailable
            return payload
        except httpx.HTTPError:
            raise ExecutorUnavailable from None

    async def get_scale_target(self, namespace: str, deployment: str) -> ScaleTarget:
        if namespace != self._policy.namespace or not self._policy.supports("scale", deployment):
            raise ValueError("Target is outside the scale policy")
        path = "/internal/scale/target"
        if deployment != self._policy.default_deployment("scale"):
            path = f"{path}?deployment={deployment}"
        payload = await self._request(path)
        try:
            target = ScaleTarget(**payload)
        except TypeError:
            raise ExecutorUnavailable from None
        if (
            (target.namespace, target.name) != (namespace, deployment)
            or not isinstance(target.uid, str) or not isinstance(target.resource_version, str)
            or type(target.replicas) is not int
        ):
            raise ExecutorUnavailable
        return target

    async def dry_run_scale(self, proposal: ScaleProposal) -> tuple[dict[str, str], ...]:
        response = await self._request("/internal/scale/preview", proposal.document())
        diff = response.get("diff")
        if not isinstance(diff, list):
            raise ExecutorUnavailable
        return tuple(diff)

    async def preview_remediation(
        self, kind: RemediationKind, *, deployment: str | None = None, memory_mib: int | None = None,
    ) -> tuple[RemediationAction, tuple[dict[str, str], ...]]:
        body: dict[str, str | int] = {"kind": kind}
        if deployment is not None:
            body["deployment"] = deployment
        if memory_mib is not None:
            body["memoryMiB"] = memory_mib
        response = await self._request("/internal/remediation/preview", body)
        if not isinstance(response.get("diff"), list) or not isinstance(response.get("action"), dict):
            raise ExecutorUnavailable
        try:
            return RemediationAction.from_document(response["action"], policy=self._policy), tuple(response["diff"])
        except ValueError:
            raise ExecutorUnavailable from None


class ScaleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    replicas: Annotated[int, Field(strict=True, ge=1, le=20)]
    deployment: Annotated[str, Field(pattern=r"^[a-zA-Z0-9-]{1,64}$")] | None = None


class RemediationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: RemediationKind
    deployment: Annotated[str, Field(pattern=r"^[a-zA-Z0-9-]{1,64}$")] | None = None
    memoryMiB: Annotated[int | None, Field(strict=True, ge=64, le=16384)] = None

    @model_validator(mode="after")
    def check_memory_limit(self):
        if (self.kind == "increase_memory_limit") != (self.memoryMiB is not None):
            raise ValueError("memoryMiB is required for memory limit increases and unavailable for other actions")
        return self


class ApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    proposalId: Annotated[str, Field(pattern=r"^proposal-[a-f0-9]{32}$")]


class RejectionRequest(ApprovalRequest):
    instruction: Annotated[str, Field(min_length=1, max_length=2000)]


class AuthorizationPolicyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: AuthorizationMode
    timeoutSeconds: Annotated[int, Field(strict=True, ge=15, le=3600)] = 60


NotifyEventName = Literal["pending_proposal", "auto_approved", "auto_rejected_fallback", "execution_completed"]


class NotificationWebhookRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = True
    url: Annotated[str, Field(max_length=1024)] | None = None
    events: list[NotifyEventName] = Field(
        default_factory=lambda: ["pending_proposal", "auto_approved", "auto_rejected_fallback", "execution_completed"],
        max_length=8,
    )
    clearUrl: bool = False


def _service(request: Request) -> ApprovalService:
    service = getattr(request.app.state, "approvals", None)
    if service is None:
        raise HTTPException(409, "Action approval is disabled")
    return service


@router.post("/threads/{thread_id}/scale-proposals", status_code=201)
async def preview_scale(thread_id: ThreadID, request: Request, operator: Authenticated, body: ScaleRequest) -> dict:
    service = _service(request)
    try:
        target_dep = body.deployment or service._policy.default_deployment("scale")
        rule = service._policy.rule_for(target_dep)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None
    if rule is not None and rule.allow_scale and not rule.min_replicas < body.replicas <= rule.max_replicas:
        raise HTTPException(422, f"Replica count must stay between {rule.min_replicas + 1} and {rule.max_replicas}")
    try:
        kwargs = {"deployment": body.deployment} if body.deployment is not None else {}
        proposal = await service.propose_scale(thread_id, body.replicas, operator.subject, **kwargs)
        return {"proposalId": proposal["id"], "status": proposal["status"]}
    except LookupError:
        raise HTTPException(404, "Thread not found") from None
    except ExecutorUnavailable:
        raise HTTPException(503, "Scale preview is unavailable") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.post("/threads/{thread_id}/approve", status_code=202)
async def approve_action(thread_id: ThreadID, request: Request, operator: Authenticated,
                        body: ApprovalRequest | None = None) -> dict:
    service = _service(request)
    if body is None:
        raise HTTPException(422, "An exact proposal ID is required")
    try:
        result = await service.approve(thread_id, body.proposalId, operator.subject)
        if metrics := getattr(request.app.state, "metrics", None):
            metrics.record_approval("approved")
        return result
    except LookupError:
        raise HTTPException(404, "Proposal not found") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.post("/threads/{thread_id}/reject", status_code=202)
async def reject_action(thread_id: ThreadID, request: Request, operator: Authenticated,
                       body: RejectionRequest | None = None) -> dict:
    service = _service(request)
    if body is None:
        raise HTTPException(422, "An exact proposal ID and instruction are required")
    try:
        result = await service.reject(thread_id, body.proposalId, operator.subject, body.instruction)
        if metrics := getattr(request.app.state, "metrics", None):
            metrics.record_approval("rejected")
        return result
    except LookupError:
        raise HTTPException(404, "Proposal not found") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.post("/threads/{thread_id}/remediation-proposals", status_code=201)
async def preview_remediation(thread_id: ThreadID, request: Request, operator: Authenticated,
                              body: RemediationRequest) -> dict:
    service = _service(request)
    if body.kind == "increase_memory_limit" and body.memoryMiB is not None:
        try:
            target_dep = body.deployment or service._policy.default_deployment(body.kind)
            rule = service._policy.rule_for(target_dep)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None
        if rule is not None and rule.allow_memory_limit and not rule.min_memory_mib <= body.memoryMiB <= rule.max_memory_mib:
            raise HTTPException(422, f"memoryMiB must stay between {rule.min_memory_mib} and {rule.max_memory_mib}")
    try:
        kwargs = {"memory_mib": body.memoryMiB}
        if body.deployment is not None:
            kwargs["deployment"] = body.deployment
        proposal = await service.propose_remediation(
            thread_id, body.kind, operator.subject, **kwargs,
        )
        return {"proposalId": proposal["id"], "status": proposal["status"]}
    except LookupError:
        raise HTTPException(404, "Thread not found") from None
    except ExecutorUnavailable:
        raise HTTPException(503, "Remediation preview is unavailable") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.post("/threads/{thread_id}/hold-approval", status_code=200)
async def hold_auto_approval(
    thread_id: ThreadID, request: Request, operator: Authenticated, body: ApprovalRequest,
) -> dict:
    try:
        return await _service(request).hold_auto_review(thread_id, body.proposalId, operator.subject)
    except LookupError:
        raise HTTPException(404, "Proposal not found") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from None


@router.get("/policy/authorization")
async def get_authorization_policy(request: Request, _: Authenticated) -> dict:
    instance = getattr(request.app.state, "console", None)
    if instance is None:
        raise HTTPException(503, "Console is initializing")
    snapshot = await instance.store.snapshot()
    return snapshot.get("authorizationPolicy") or dict(DEFAULT_AUTHORIZATION_POLICY)


@router.post("/policy/authorization")
async def update_authorization_policy(
    request: Request, operator: Authenticated, body: AuthorizationPolicyRequest,
) -> dict:
    instance = getattr(request.app.state, "console", None)
    if instance is None:
        raise HTTPException(503, "Console is initializing")
    coordinator = getattr(request.app.state, "auto_approval", None)
    try:
        return await set_authorization_policy(
            instance.store,
            body.mode,
            body.timeoutSeconds,
            operator.subject,
            on_updated=(lambda: coordinator.notify_proposal()) if coordinator is not None else None,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


def _webhook_notifier(request: Request):
    notifier = getattr(request.app.state, "webhook_notifier", None)
    if notifier is None:
        raise HTTPException(503, "Notification service is unavailable")
    return notifier


@router.get("/notifications/webhook")
async def get_notification_webhook(request: Request, _: Authenticated) -> dict:
    return await _webhook_notifier(request).public_config()


@router.post("/notifications/webhook")
async def update_notification_webhook(
    request: Request, operator: Authenticated, body: NotificationWebhookRequest,
) -> dict:
    notifier = _webhook_notifier(request)
    try:
        saved = await notifier.update_config(
            enabled=body.enabled,
            url=body.url,
            events=list(body.events),
            clear_url=body.clearUrl,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    instance = getattr(request.app.state, "console", None)
    if instance is not None:
        await instance.audit_tool_read(
            "notification_webhook",
            "control-plane",
            operator.subject,
            f"更新出站通知 Webhook（enabled={saved['enabled']}, configured={saved['configured']}）",
        )
    return saved


@router.post("/notifications/webhook/test")
async def test_notification_webhook(request: Request, operator: Authenticated) -> dict:
    notifier = _webhook_notifier(request)
    try:
        result = await notifier.send_test()
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    instance = getattr(request.app.state, "console", None)
    if instance is not None:
        await instance.audit_tool_read(
            "notification_webhook_test",
            "control-plane",
            operator.subject,
            f"出站 Webhook 测试（ok={result['ok']}, status={result['statusCode']}）",
        )
    return result
