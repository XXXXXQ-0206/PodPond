"""Provision the local PodPond identity database and initial Keycloak operator."""

import argparse
import base64
import hashlib
import json
import re
import secrets
import subprocess
from pathlib import Path


REALM_FILE = Path(__file__).with_name("realm.json")
HASH_ITERATIONS = 210_000
DATABASE = "podpond_oidc"
NAMESPACE = "podpond-system"
SECRET = "podpond-oidc"


def read_password(filename: Path) -> str:
    password = filename.read_text(encoding="utf-8-sig").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", password):
        raise ValueError("Credential files must each contain 32 to 128 URL-safe characters.")
    return password


def encoded(value: str | bytes) -> str:
    if isinstance(value, str):
        value = value.encode()
    return base64.b64encode(value).decode("ascii")


def realm_document(password: str) -> dict:
    salt = secrets.token_bytes(16)
    key = hashlib.pbkdf2_hmac("sha512", password.encode(), salt, HASH_ITERATIONS)
    realm = json.loads(REALM_FILE.read_text(encoding="utf-8"))
    realm["users"] = [{
        "username": "podpond-operator",
        "firstName": "PodPond",
        "lastName": "Operator",
        "email": "operator@podpond.invalid",
        "enabled": True,
        "realmRoles": ["operator", "offline_access"],
        "credentials": [{
            "type": "password",
            "credentialData": json.dumps({
                "algorithm": "pbkdf2-sha512",
                "hashIterations": HASH_ITERATIONS,
                "additionalParameters": {},
            }),
            "secretData": json.dumps({
                "value": encoded(key),
                "salt": encoded(salt),
                "additionalParameters": {},
            }),
        }],
    }]
    return realm


def bootstrap_database(kube: list[str], password: str) -> None:
    # psql expands the password as an SQL literal before executing the generated statements.
    sql = rf"""
\set ON_ERROR_STOP on
\set oidc_password '{password}'
SELECT format('CREATE ROLE {DATABASE} LOGIN PASSWORD %L', :'oidc_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{DATABASE}')
\gexec
SELECT format('ALTER ROLE {DATABASE} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', :'oidc_password')
\gexec
SELECT 'CREATE DATABASE {DATABASE} OWNER {DATABASE}'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '{DATABASE}')
\gexec
REVOKE ALL ON DATABASE {DATABASE} FROM PUBLIC;
"""
    result = subprocess.run(
        [*kube, "exec", "-i", "podpond-postgres-0", "--", "psql", "-X", "-q",
         "-U", "podpond", "-d", "postgres"],
        input=sql, text=True, capture_output=True, timeout=30, check=False,
    )
    if result.returncode:
        raise RuntimeError("PostgreSQL identity database preparation failed.")


def provision(kube: list[str], database_password: str, operator_password: str) -> None:
    bootstrap_database(kube, database_password)
    secret = {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": SECRET, "namespace": NAMESPACE},
        "type": "Opaque",
        "data": {
            "database-password": encoded(database_password),
            "podpond-realm.json": encoded(json.dumps(realm_document(operator_password))),
        },
    }
    result = subprocess.run(
        [*kube, "apply", "--server-side", "--field-manager=podpond-oidc-bootstrap", "-f", "-"],
        input=json.dumps(secret), text=True, capture_output=True, timeout=30, check=False,
    )
    if result.returncode:
        raise RuntimeError("Kubernetes identity Secret provisioning failed.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kubeconfig", type=Path, required=True)
    parser.add_argument("--context", required=True)
    parser.add_argument("--database-password-file", type=Path, required=True)
    parser.add_argument("--operator-password-file", type=Path, required=True)
    args = parser.parse_args()
    kube = [
        "kubectl", "--kubeconfig", str(args.kubeconfig), "--context", args.context,
        "--request-timeout=15s", "-n", NAMESPACE,
    ]
    try:
        provision(kube, read_password(args.database_password_file), read_password(args.operator_password_file))
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as exc:
        message = str(exc) if type(exc) in (RuntimeError, ValueError) else "Identity preparation could not run."
        parser.exit(status=1, message=message + "\n")
    print("PodPond identity database and realm seed are ready.")


if __name__ == "__main__":
    main()
