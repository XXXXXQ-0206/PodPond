import asyncio
import ipaddress
from datetime import UTC, datetime, timedelta
from pathlib import Path
import sqlite3
import ssl

from alembic import command
from alembic.config import Config
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
import httpx
import pytest
from sqlalchemy.engine import make_url
from sqlalchemy.ext import asyncio as sqlalchemy_asyncio

from app.config import Settings
from app.main import create_app


def migration_config(monkeypatch, database_url: str) -> Config:
    directory = Path(__file__).resolve().parents[1]
    monkeypatch.chdir(directory)
    monkeypatch.setenv("PODPOND_DATABASE_URL", database_url)
    return Config(str(directory / "alembic.ini"))


def test_alembic_preserves_runtime_driver_and_tls_parameters(monkeypatch):
    raw_url = "postgresql+asyncpg://demo:p%40ss@localhost/podpond?ssl=require"
    configuration = migration_config(monkeypatch, raw_url)

    class ConfigurationCaptured(Exception):
        pass

    def capture(options, *, prefix, **_):
        assert make_url(options[prefix + "url"]) == make_url(raw_url)
        raise ConfigurationCaptured

    monkeypatch.setattr(sqlalchemy_asyncio, "async_engine_from_config", capture)
    with pytest.raises(ConfigurationCaptured):
        command.upgrade(configuration, "head")


def test_async_alembic_migrates_new_sqlite_database(tmp_path, monkeypatch):
    database = tmp_path / "migrated.db"
    configuration = migration_config(monkeypatch, f"sqlite+aiosqlite:///{database.as_posix()}")
    command.upgrade(configuration, "head")
    command.upgrade(configuration, "head")

    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT version_num FROM alembic_version").fetchone() == ("0003_worker_relay_and_retention",)
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        assert {
            "console_projection", "console_event", "console_spill",
            "console_relay_state", "console_worker_heartbeat",
        } <= tables
        columns = {row[1] for row in connection.execute("PRAGMA table_info(console_spill)")}
        assert "created_at" in columns
        indexes = {row[1] for row in connection.execute("PRAGMA index_list(console_spill)")}
        assert "ix_console_spill_created_at" in indexes


async def test_oidc_transport_trusts_configured_private_pem_with_verification(tmp_path, monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "PodPond test CA")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(x509.KeyUsage(True, False, True, False, False, True, True, None, None), critical=True)
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
        .sign(key, hashes.SHA256())
    )
    ca_file, key_file = tmp_path / "ca.pem", tmp_path / "key.pem"
    ca_file.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_file.write_bytes(key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
    ))
    tls_server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls_server.load_cert_chain(ca_file, key_file)

    async def discovery(reader, writer):
        try:
            await reader.readuntil(b"\r\n\r\n")
            writer.write(b'HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}')
            await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()

    async with await asyncio.start_server(discovery, "127.0.0.1", ssl=tls_server) as server:
        port = server.sockets[0].getsockname()[1]
        issuer = f"https://127.0.0.1:{port}"
        monkeypatch.setenv("PODPOND_UPSTREAM_CA_BUNDLE", str(ca_file))
        settings = Settings(oidc_issuer=issuer, oidc_audience="test")
        context = settings.upstream_tls_context()
        assert set(httpx.create_ssl_context(trust_env=False).get_ca_certs(binary_form=True)) <= set(
            context.get_ca_certs(binary_form=True)
        )
        assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
        app = create_app(settings)
        async with httpx.AsyncClient(trust_env=False) as unconfigured, app.router.lifespan_context(app):
            with pytest.raises(httpx.ConnectError):
                await unconfigured.get(issuer)
            assert await app.state.oidc_verifier._read_document(issuer) == {"ok": True}
