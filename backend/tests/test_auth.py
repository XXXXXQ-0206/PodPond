import json
import time
from collections.abc import AsyncIterator
from typing import Annotated

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI
from jwt.algorithms import RSAAlgorithm
from pydantic import SecretStr

from app.auth import OidcVerifier, Operator, require_administrator, require_operator
from app.config import Settings

ISSUER = "https://id.example.test/tenant"
AUDIENCE = "podpond-api"


class FakeIdentityProvider:
    def __init__(self) -> None:
        self.keys = {kid: rsa.generate_private_key(public_exponent=65537, key_size=2048) for kid in ("first", "second")}
        self.published = ["first"]
        self.jwks_url = ISSUER + "/keys"
        self.requests: list[str] = []
        self.available = True

    def handle(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.requests.append(url)
        if not self.available:
            return httpx.Response(503)
        if url == ISSUER + "/.well-known/openid-configuration":
            return httpx.Response(200, json={"issuer": ISSUER, "jwks_uri": self.jwks_url})
        if url == self.jwks_url:
            keys = [
                dict(json.loads(RSAAlgorithm.to_jwk(self.keys[kid].public_key())), kid=kid, alg="RS256", use="sig")
                for kid in self.published
            ]
            return httpx.Response(200, json={"keys": keys})
        raise AssertionError("Unexpected discovery request")

    def token(self, kid: str = "first", signer: str | None = None, **overrides) -> str:
        claims = {
            "iss": ISSUER,
            "aud": AUDIENCE,
            "exp": int(time.time()) + 300,
            "sub": "test-operator",
            "roles": ["operator"],
            **overrides,
        }
        return jwt.encode(claims, self.keys[signer or kid], algorithm="RS256", headers={"kid": kid})


def auth_app(settings: Settings, verifier: OidcVerifier | None = None) -> FastAPI:
    app = FastAPI()
    app.state.settings = settings
    app.state.oidc_verifier = verifier

    @app.get("/session")
    async def session(operator: Annotated[Operator, Depends(require_operator)]) -> dict:
        return {"subject": operator.subject, "roles": sorted(operator.roles)}

    @app.get("/admin")
    async def admin(operator: Annotated[Operator, Depends(require_administrator)]) -> dict:
        return {"subject": operator.subject}

    return app


@pytest.fixture
async def oidc() -> AsyncIterator[tuple[FakeIdentityProvider, OidcVerifier, httpx.AsyncClient]]:
    provider = FakeIdentityProvider()
    settings = Settings(oidc_issuer=ISSUER, oidc_audience=AUDIENCE)
    async with httpx.AsyncClient(transport=httpx.MockTransport(provider.handle)) as discovery_client:
        verifier = OidcVerifier(settings, discovery_client)
        transport = httpx.ASGITransport(app=auth_app(settings, verifier))
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            yield provider, verifier, client


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": "Bearer " + token}


async def test_operator_access_and_role_gate(oidc) -> None:
    provider, _, client = oidc
    headers = bearer(provider.token())
    response = await client.get("/session", headers=headers)
    assert response.status_code == 200
    assert response.json() == {"subject": "test-operator", "roles": ["operator"]}
    assert (await client.get("/admin", headers=headers)).status_code == 403
    admin_headers = bearer(provider.token(roles=["administrator"]))
    assert (await client.get("/admin", headers=admin_headers)).status_code == 200
    denied = bearer(provider.token(roles=["viewer"]))
    assert (await client.get("/session", headers=denied)).status_code == 403
    assert len(provider.requests) == 2


@pytest.mark.parametrize("override", [
    {"iss": "https://other.example.test"},
    {"aud": "another-api"},
    {"exp": 0},
    {"sub": ""},
    {"roles": "operator"},
])
async def test_invalid_claims_are_rejected(oidc, override) -> None:
    provider, _, client = oidc
    response = await client.get("/session", headers=bearer(provider.token(**override)))
    assert response.status_code == 401
    assert response.headers["WWW-Authenticate"] == "Bearer"
    assert response.json() == {"detail": "Valid bearer authentication is required"}


async def test_missing_and_multiple_auth_headers_are_rejected_without_discovery(oidc) -> None:
    provider, _, client = oidc
    assert (await client.get("/session")).status_code == 401
    token = provider.token()
    response = await client.get("/session", headers=[("Authorization", "Bearer " + token)] * 2)
    assert response.status_code == 401
    assert provider.requests == []


async def test_algorithm_and_bad_signature_are_rejected(oidc) -> None:
    provider, _, client = oidc
    unsigned = jwt.encode({"sub": "test"}, key="", algorithm="none", headers={"kid": "first"})
    assert (await client.get("/session", headers=bearer(unsigned))).status_code == 401
    assert provider.requests == []
    forged = provider.token(kid="first", signer="second")
    assert (await client.get("/session", headers=bearer(forged))).status_code == 401


async def test_unknown_key_rotation_refresh_is_rate_limited(oidc) -> None:
    provider, verifier, client = oidc
    assert (await client.get("/session", headers=bearer(provider.token()))).status_code == 200
    rotated = bearer(provider.token("second"))
    assert (await client.get("/session", headers=rotated)).status_code == 401
    assert len(provider.requests) == 2
    provider.published = ["second"]
    verifier.retry_at = 0  # Advance the refresh window without sleeping.
    assert (await client.get("/session", headers=rotated)).status_code == 200
    assert len(provider.requests) == 4
    assert (await client.get("/session", headers=bearer(provider.token()))).status_code == 401
    assert len(provider.requests) == 4


async def test_discovery_only_accepts_same_origin_https_keys(oidc) -> None:
    provider, _, client = oidc
    provider.jwks_url = "https://different.example.test/keys"
    response = await client.get("/session", headers=bearer(provider.token()))
    assert response.status_code == 503
    assert response.json() == {"detail": "Identity provider temporarily unavailable"}
    assert provider.requests == [ISSUER + "/.well-known/openid-configuration"]


async def test_identity_provider_outage_fails_closed(oidc) -> None:
    provider, _, client = oidc
    provider.available = False
    assert (await client.get("/session", headers=bearer(provider.token()))).status_code == 503
    assert (await client.get("/session", headers=bearer(provider.token()))).status_code == 503
    assert len(provider.requests) == 1


async def test_dev_token_is_loopback_only_and_grants_operator_access() -> None:
    local_token = "test-local-operator-token"
    app = auth_app(Settings(dev_operator_token=SecretStr(local_token)))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("127.0.0.1", 1234)), base_url="http://test"
    ) as client:
        headers = bearer(local_token)
        assert (await client.get("/session", headers=headers)).json() == {
            "subject": "local-development",
            "roles": ["operator"],
        }
        assert (await client.get("/admin", headers=headers)).status_code == 403
        assert (await client.get("/session", headers=bearer("different-local-token"))).status_code == 401
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("192.0.2.2", 1234)), base_url="http://test"
    ) as client:
        forwarded = {**bearer(local_token), "X-Forwarded-For": "127.0.0.1"}
        assert (await client.get("/session", headers=forwarded)).status_code == 401
