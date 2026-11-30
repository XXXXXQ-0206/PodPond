"""Run the authenticated PodPond preflight for the dedicated Windows K3s."""

import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import time

import httpx


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "oidc"))
from verify import CONTROL, flow, read_password


HOST = "podpond.127.0.0.1.sslip.io"


@contextmanager
def worker_gateway(kubeconfig):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    forward = subprocess.Popen([
        "kubectl", "--kubeconfig", str(kubeconfig), "--context", "podpond-local",
        "-n", "kube-system", "port-forward", "--address", "127.0.0.1",
        "svc/podpond-worker-https", f"{port}:443",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(40):
            if forward.poll() is not None:
                break
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                    break
            except OSError:
                time.sleep(0.2)
        else:
            raise RuntimeError("Worker gateway forward did not listen")
        if forward.poll() is not None:
            raise RuntimeError("Worker gateway forward exited")
        yield port
    finally:
        if forward.poll() is None:
            forward.terminate()
            forward.wait(timeout=8)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, default=Path(os.environ["LOCALAPPDATA"]) / "PodPond/runtime")
    args = parser.parse_args()
    runtime = args.runtime.resolve()
    kubeconfig = runtime / "kubeconfig.yaml"
    ca = runtime / "gateway/ca.pem"
    context = ssl.create_default_context(cafile=str(ca))
    password = read_password(runtime / "credentials/oidc-operator-password")
    try:
        with httpx.Client(verify=context, trust_env=False, timeout=12) as client:
            token = flow(client, password, check_api=True)
    except (ValueError, httpx.HTTPError, OSError) as exc:
        parser.exit(1, f"Local identity verification failed: {type(exc).__name__}\n")
    print("PASS real Keycloak S256 authorization and FastAPI operator access", flush=True)
    with worker_gateway(kubeconfig) as port:
        subprocess.run([
            sys.executable, str(HERE.parent / "preflight.py"),
            "--kubeconfig", str(kubeconfig), "--context", "podpond-local",
            "--operator-url", CONTROL, "--alerts-url", f"https://alerts.{HOST}:28443",
            "--worker-url", f"https://worker.{HOST}:{port}", "--ca-bundle", str(ca),
            "--connect-to", f"worker.{HOST}=127.0.0.1",
        ], check=True, env={**os.environ, "PODPOND_PREFLIGHT_OPERATOR_TOKEN": token})


if __name__ == "__main__":
    main()
