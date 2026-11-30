import asyncio
import json
import time
from dataclasses import dataclass
from hmac import compare_digest
from ipaddress import ip_address
from typing import Annotated
from urllib.parse import urlsplit

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicKey
from fastapi import Depends, HTTPException, Request

from app.config import Settings

_MAX_DOCUMENT_BYTES = 256 * 1024
_KEY_TTL_SECONDS = 300
_REFRESH_COOLDOWN_SECONDS = 15
_ALGORITHM = "RS256"


@dataclass(frozen=True)
class Operator:
    subject: str
    roles: frozenset[str]
    display_name: str | None = None


class ProviderUnavailable(Exception):
    pass


def _https_origin(address: str) -> tuple[str, int]:
    if len(address) > 2048 or any(char.isspace() for char in address) or "\\" in address:
        raise ValueError("Invalid OIDC URL")
    parsed = urlsplit(address)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
        or parsed.query
    ):
        raise ValueError("OIDC endpoints must use HTTPS without URL credentials")
    return parsed.hostname, parsed.port or 443


class OidcVerifier:
    def __init__(self, settings: Settings, client: httpx.AsyncClient) -> None:
        self.issuer = settings.oidc_issuer
        self.audience = settings.oidc_audience
        self.roles_claim = settings.oidc_roles_claim
        if not self.issuer or not self.audience:
            raise ValueError("Configure both the OIDC issuer and API audience")
        self.origin = _https_origin(self.issuer)
        self.client = client
        self.keys: dict[str, RSAPublicKey] = {}
        self.expires_at = 0.0
        self.retry_at = 0.0
        self.refresh_failed = False
        self.lock = asyncio.Lock()

    async def _read_document(self, address: str) -> dict:
        async with self.client.stream("GET", address, follow_redirects=False) as response:
            response.raise_for_status()
            data = bytearray()
            async for chunk in response.aiter_bytes(chunk_size=16 * 1024):
                data.extend(chunk)
                if len(data) > _MAX_DOCUMENT_BYTES:
                    raise ValueError("OIDC response exceeds size limit")
        document = json.loads(data)
        if not isinstance(document, dict):
            raise ValueError("Invalid OIDC document")
        return document

    async def _download_keys(self) -> dict[str, RSAPublicKey]:
        async with asyncio.timeout(8):
            metadata = await self._read_document(
                self.issuer.rstrip("/") + "/.well-known/openid-configuration"
            )
            jwks_uri = metadata.get("jwks_uri")
            if (
                metadata.get("issuer") != self.issuer
                or not isinstance(jwks_uri, str)
                or _https_origin(jwks_uri) != self.origin
            ):
                raise ValueError("Invalid OIDC discovery metadata")
            document = await self._read_document(jwks_uri)

        entries = document.get("keys")
        if not isinstance(entries, list) or len(entries) > 64:
            raise ValueError("Invalid OIDC key set")
        keys: dict[str, RSAPublicKey] = {}
        for entry in entries:
            if (
                not isinstance(entry, dict)
                or entry.get("kty") != "RSA"
                or entry.get("alg", _ALGORITHM) != _ALGORITHM
                or entry.get("use", "sig") != "sig"
                or entry.get("key_ops", ["verify"]) != ["verify"]
                or "d" in entry
            ):
                continue
            key_id = entry.get("kid")
            if not isinstance(key_id, str) or not 0 < len(key_id) <= 128:
                continue
            key = jwt.PyJWK.from_dict(entry, algorithm=_ALGORITHM).key
            if not isinstance(key, RSAPublicKey) or not 2048 <= key.key_size <= 4096:
                continue
            if key_id in keys:
                raise ValueError("OIDC key set has duplicate signing key IDs")
            keys[key_id] = key
        if not keys:
            raise ValueError("OIDC key set has no eligible signing keys")
        return keys

    async def _key(self, key_id: str) -> RSAPublicKey:
        now = time.monotonic()
        if now < self.expires_at and key_id in self.keys:
            return self.keys[key_id]

        async with self.lock:
            now = time.monotonic()
            key = self.keys.get(key_id) if now < self.expires_at else None
            if key is not None:
                return key
            if now >= self.retry_at:
                try:
                    self.keys = await self._download_keys()
                    self.expires_at = time.monotonic() + _KEY_TTL_SECONDS
                    self.refresh_failed = False
                except (ValueError, TypeError, OverflowError, jwt.PyJWTError, httpx.HTTPError, TimeoutError):
                    self.refresh_failed = True
                finally:
                    self.retry_at = time.monotonic() + _REFRESH_COOLDOWN_SECONDS
            if self.refresh_failed:
                raise ProviderUnavailable
            key = self.keys.get(key_id) if time.monotonic() < self.expires_at else None
            if key is None:
                raise jwt.InvalidTokenError("Unknown signing key")
            return key

    async def verify(self, token: str) -> Operator:
        header = jwt.get_unverified_header(token)
        key_id = header.get("kid")
        if header.get("alg") != _ALGORITHM or not isinstance(key_id, str) or not 0 < len(key_id) <= 128:
            raise jwt.InvalidTokenError("Invalid signing key or algorithm")
        claims = jwt.decode(
            token,
            key=await self._key(key_id),
            algorithms=[_ALGORITHM],
            audience=self.audience,
            issuer=self.issuer,
            options={"require": ["exp", "iss", "aud", "sub"]},
        )
        subject = claims["sub"]
        roles = claims.get(self.roles_claim, [])
        if (
            not isinstance(subject, str)
            or not subject.strip()
            or len(subject) > 256
            or not isinstance(roles, list)
            or len(roles) > 128
            or any(not isinstance(role, str) or not 0 < len(role) <= 128 for role in roles)
        ):
            raise jwt.InvalidTokenError("Invalid subject or roles")
        display_name = next((value.strip() for field in ("preferred_username", "name")
                             if isinstance(value := claims.get(field), str)
                             and 0 < len(value.strip()) <= 100 and value.isprintable()), None)
        return Operator(subject=subject, roles=frozenset(roles), display_name=display_name)


def _is_loopback(request: Request) -> bool:
    if request.client is None:
        return False
    try:
        return ip_address(request.client.host).is_loopback
    except ValueError:
        return False


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=401,
        detail="Valid bearer authentication is required",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def require_operator(request: Request) -> Operator:
    auth = request.headers.getlist("authorization")
    if len(auth) != 1:
        raise _unauthorized()
    scheme, _, token = auth[0].partition(" ")
    if scheme.lower() != "bearer" or not 0 < len(token) <= 16 * 1024 or not token.isascii() or any(
        char.isspace() for char in token
    ):
        raise _unauthorized()

    settings: Settings = request.app.state.settings
    dev_token = settings.dev_operator_token
    if settings.environment == "development" and dev_token is not None and _is_loopback(request):
        if compare_digest(token.encode("ascii"), dev_token.get_secret_value().encode("utf-8")):
            return Operator(subject="local-development", roles=frozenset({"operator"}))

    verifier: OidcVerifier | None = getattr(request.app.state, "oidc_verifier", None)
    if verifier is None:
        raise _unauthorized()
    try:
        operator = await verifier.verify(token)
    except (jwt.InvalidTokenError, ValueError, TypeError, OverflowError):
        raise _unauthorized() from None
    except ProviderUnavailable:
        raise HTTPException(status_code=503, detail="Identity provider temporarily unavailable") from None
    if operator.roles.isdisjoint({"operator", "administrator"}):
        raise HTTPException(status_code=403, detail="Operator role is required")
    return operator


async def require_administrator(operator: Annotated[Operator, Depends(require_operator)]) -> Operator:
    if "administrator" not in operator.roles:
        raise HTTPException(status_code=403, detail="Administrator role is required")
    return operator
