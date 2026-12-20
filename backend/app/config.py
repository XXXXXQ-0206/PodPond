import ssl
from typing import Literal
from urllib.parse import urlsplit

import httpx
from pydantic import Field, FilePath, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.policy import ClusterPolicy, load_policy


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="PODPOND_",
        env_file=".env",
        extra="ignore",
    )

    service_name: str = "PodPond API"
    environment: Literal["development", "production"] = "development"
    api_prefix: Literal["/api/v1"] = "/api/v1"
    namespace_allowlist: tuple[str, ...] = ("demo-app",)
    policy_file: FilePath | None = None
    database_url: SecretStr | None = None
    redis_url: SecretStr | None = None
    worker_token: SecretStr | None = None
    model_relay_token: SecretStr | None = None
    executor_preview_url: str | None = None
    executor_shared_token: SecretStr | None = None
    upstream_ca_bundle: FilePath | None = None
    cluster_mode: Literal["disabled", "in_cluster", "kubeconfig"] = "disabled"
    kubeconfig_path: str | None = None
    kubeconfig_context: str | None = None
    prometheus_url: str | None = None
    oidc_issuer: str | None = None
    oidc_audience: str | None = None
    oidc_roles_claim: str = "roles"
    dev_operator_token: SecretStr | None = None
    alertmanager_token: SecretStr | None = None
    notify_webhook_url: SecretStr | None = None
    cluster_poll_seconds: float = Field(default=15, ge=1, le=300)
    worker_concurrency: int = Field(default=4, ge=1, le=16)
    embedded_watchdog: bool = True

    def active_policy(self) -> ClusterPolicy:
        return load_policy(str(self.policy_file) if self.policy_file else None)

    def upstream_tls_context(self) -> ssl.SSLContext | Literal[True]:
        if self.upstream_ca_bundle is None:
            return True
        context = httpx.create_ssl_context(trust_env=False)
        context.load_default_certs()
        context.load_verify_locations(cafile=str(self.upstream_ca_bundle))
        return context

    @model_validator(mode="after")
    def validate_scope(self):
        policy = self.active_policy()
        if self.policy_file is None:
            if self.namespace_allowlist != ("demo-app",):
                raise ValueError("The read-only adapter requires the demo-app namespace")
        elif self.namespace_allowlist == ("demo-app",):
            object.__setattr__(self, "namespace_allowlist", (policy.namespace,))
        elif self.namespace_allowlist != (policy.namespace,):
            raise ValueError(f"The read-only adapter requires the {policy.namespace} namespace")
        if self.cluster_mode == "kubeconfig" and not (
            self.kubeconfig_path and self.kubeconfig_context
        ):
            raise ValueError("Explicit kubeconfig path and context are required")
        if self.database_url:
            driver = urlsplit(self.database_url.get_secret_value()).scheme
            if driver not in {"postgresql+asyncpg", "sqlite+aiosqlite"}:
                raise ValueError("Unsupported database driver")
        if self.executor_preview_url:
            parsed = urlsplit(self.executor_preview_url)
            if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                    or parsed.username or parsed.password or parsed.query or parsed.fragment
                    or parsed.path not in {"", "/"}):
                raise ValueError("Invalid internal action executor endpoint")
        if self.executor_shared_token and len(self.executor_shared_token.get_secret_value()) < 32:
            raise ValueError("Action executor token is too short")
        if bool(self.worker_token) != bool(self.model_relay_token):
            raise ValueError("Configure both the Worker and model relay credentials")
        tokens = [secret.get_secret_value() for secret in (
            self.worker_token, self.model_relay_token, self.executor_shared_token,
        ) if secret]
        if any(len(token) < 32 or not token.isascii() or any(char.isspace() for char in token) for token in tokens):
            raise ValueError("Internal credentials must be at least 32 ASCII characters without whitespace")
        other_tokens = [secret.get_secret_value() for secret in (self.alertmanager_token, self.dev_operator_token) if secret]
        if len(set(tokens)) != len(tokens) or set(tokens).intersection(other_tokens):
            raise ValueError("Use distinct credentials for each internal service")
        if bool(self.executor_preview_url) != bool(self.executor_shared_token):
            raise ValueError("Configure both the action executor endpoint and credential")
        if self.notify_webhook_url:
            from app.notifications import validate_webhook_url
            validate_webhook_url(
                self.notify_webhook_url.get_secret_value(),
                allow_loopback=self.environment != "production",
            )
        if self.environment == "production" and (
            not self.database_url
            or driver != "postgresql+asyncpg"
            or not self.redis_url
            or not self.oidc_issuer
            or not self.oidc_audience
            or not self.alertmanager_token
            or len(self.alertmanager_token.get_secret_value()) < 32
            or self.dev_operator_token
            or self.cluster_mode != "in_cluster"
        ):
            raise ValueError("Production requires PostgreSQL, Redis, OIDC, webhook authentication and in-cluster access")
        return self
