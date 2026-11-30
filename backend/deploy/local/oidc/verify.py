"""Check the local Keycloak authorization-code flow without logging credentials."""

import argparse
import base64
import hashlib
import json
import secrets
import socket
import ssl
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlsplit

import httpx

from prepare import read_password


ISSUER = "https://login.podpond.127.0.0.1.sslip.io:28443/realms/podpond"
CONTROL = "https://podpond.127.0.0.1.sslip.io:28443"
CLIENT_ID = "podpond-desktop"
AUDIENCE = "podpond-api"


class LoginForm(HTMLParser):
    action: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        fields = dict(attrs)
        if tag == "form" and fields.get("id") == "kc-form-login":
            self.action = fields.get("action")


def decode_segment(segment: str) -> dict:
    return json.loads(base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)))


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def has_operator_roles(roles) -> bool:
    return isinstance(roles, list) and "operator" in roles and all(
        role in ("operator", "offline_access") for role in roles
    )


def check_claims(access: str) -> None:
    header, body, _ = access.split(".")
    require(decode_segment(header).get("alg") == "RS256", "Access token must use RS256.")
    claims = decode_segment(body)
    require(claims.get("iss") == ISSUER, "Access token issuer differs from discovery.")
    subject = claims.get("sub")
    require(isinstance(subject, str) and bool(subject.strip()), "Access token lacks the subject claim.")
    audiences = claims.get("aud")
    require(
        audiences == AUDIENCE or (isinstance(audiences, list) and AUDIENCE in audiences),
        "Access token lacks the PodPond API audience.",
    )
    require(has_operator_roles(claims.get("roles")), "Access token must grant only operator access.")


def flow(client: httpx.Client, password: str, check_api: bool) -> str:
    metadata = client.get(ISSUER + "/.well-known/openid-configuration").raise_for_status().json()
    require(metadata.get("issuer") == ISSUER, "Keycloak discovery returned another issuer.")
    for field in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
        require(metadata[field].startswith(ISSUER + "/"), "OIDC discovery redirects to another issuer.")
    keys = client.get(metadata["jwks_uri"]).raise_for_status().json()["keys"]
    require(
        any(key.get("kty") == "RSA" and key.get("alg") == "RS256" and key.get("use") == "sig" for key in keys),
        "Keycloak did not publish an RS256 signing key.",
    )

    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        callback = f"http://127.0.0.1:{listener.getsockname()[1]}/callback"
        verifier = secrets.token_urlsafe(32)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        state = secrets.token_urlsafe(32)
        login = client.get(metadata["authorization_endpoint"], params={
            "response_type": "code",
            "client_id": CLIENT_ID,
            "redirect_uri": callback,
            "scope": "openid profile offline_access",
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }).raise_for_status()
        form = LoginForm()
        form.feed(login.text)
        require(form.action is not None, "Keycloak authorization did not present a login form.")
        action = urljoin(ISSUER, form.action)
        require(action.startswith(ISSUER + "/"), "Keycloak login tried to submit to another issuer.")
        authorization = client.post(action, data={
            "username": "podpond-operator",
            "password": password,
        })
        destination = authorization.headers.get("location", "")
        require(authorization.is_redirect, "Keycloak did not accept operator credentials.")
        require(destination.split("?", 1)[0] == callback, "Keycloak changed the desktop callback URI.")
        fields = parse_qs(urlsplit(destination).query)
        require(fields.get("state") == [state], "Keycloak returned incorrect state.")
        require(len(fields.get("code", [])) == 1, "Keycloak did not issue an authorization code.")
        exchange = {
            "grant_type": "authorization_code",
            "client_id": CLIENT_ID,
            "redirect_uri": callback,
            "code": fields["code"][0],
            "code_verifier": verifier,
        }
        token = client.post(metadata["token_endpoint"], data=exchange).raise_for_status().json()
        require(token.get("token_type", "").lower() == "bearer", "Keycloak did not issue a bearer token.")
        check_claims(token["access_token"])
        reuse = client.post(metadata["token_endpoint"], data=exchange)
        require(reuse.status_code == 400, "Keycloak accepted an authorization code twice.")
        renewed = client.post(metadata["token_endpoint"], data={
            "grant_type": "refresh_token",
            "client_id": CLIENT_ID,
            "refresh_token": token["refresh_token"],
        }).raise_for_status().json()
        check_claims(renewed["access_token"])
        if check_api:
            response = client.get(CONTROL + "/api/v1/auth/session", headers={
                "Authorization": "Bearer " + renewed["access_token"],
            }).raise_for_status()
            require(has_operator_roles(response.json().get("roles")), "PodPond rejected the operator role.")
        return renewed["access_token"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ca-bundle", type=Path, required=True)
    parser.add_argument("--operator-password-file", type=Path, required=True)
    parser.add_argument("--check-api", action="store_true")
    args = parser.parse_args()
    try:
        context = ssl.create_default_context(cafile=args.ca_bundle)
        with httpx.Client(verify=context, trust_env=False, follow_redirects=False, timeout=10) as client:
            flow(client, read_password(args.operator_password_file), args.check_api)
    except httpx.HTTPStatusError as exc:
        parser.exit(1, f"Identity verification returned HTTP {exc.response.status_code}.\n")
    except ValueError as exc:
        message = str(exc) if type(exc) is ValueError else "OIDC returned an invalid document."
        parser.exit(1, message + "\n")
    except (httpx.HTTPError, KeyError, OSError) as exc:
        parser.exit(1, f"Identity verification failed with {type(exc).__name__}.\n")
    print("PASS Keycloak S256 authorization code, loopback callback, RS256 claims and token refresh")
    if args.check_api:
        print("PASS PodPond verified the renewed operator access token")


if __name__ == "__main__":
    main()
