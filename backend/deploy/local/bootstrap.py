"""Provision PodPond's dedicated persistent local K3s runtime."""

import argparse
import ipaddress
import json
import os
from pathlib import Path
import secrets
import subprocess


LOCAL = Path(__file__).resolve().parent
DEPLOY = LOCAL.parent
CONTEXT = "podpond-local"
GATEWAY = "podpond.127.0.0.1.sslip.io"
ISSUER = f"https://login.{GATEWAY}:28443/realms/podpond"
WORKER = f"https://worker.{GATEWAY}"


class Cluster:
    def __init__(self, kubeconfig):
        os_env = os.environ.copy()
        for name in tuple(os_env):
            if name.lower() in {"http_proxy", "https_proxy", "all_proxy"}:
                del os_env[name]
        self.env = os_env
        self.args = ["kubectl", "--kubeconfig", str(kubeconfig), "--context", CONTEXT]
        nodes = self.get("nodes")
        if [(item["metadata"]["name"], item["status"]["nodeInfo"]["kubeletVersion"].endswith("+k3s1"))
                for item in nodes["items"]] != [(CONTEXT, True)]:
            raise SystemExit("Expected the dedicated podpond-local K3s node.")

    def run(self, *args, payload=None, capture=False):
        result = subprocess.run(self.args + list(args), input=payload, capture_output=capture,
                                text=True, check=True, env=self.env)
        return result.stdout

    def get(self, *args):
        return json.loads(self.run("get", *args, "-o", "json", capture=True))

    def apply(self, *documents):
        self.run("apply", "--server-side", "-f", "-", payload=json.dumps({
            "apiVersion": "v1", "kind": "List", "items": list(documents),
        }))

    def files(self, *names):
        for name in names:
            self.run("apply", "--server-side", "-f", str(DEPLOY / name))

    def phase(self, name):
        rendered = subprocess.run(["kubectl", "kustomize", str(DEPLOY.parent / "deploy-local")],
                                  capture_output=True, text=True, check=True).stdout
        self.run("apply", "--server-side", "-l", f"podpond.io/install-phase={name}",
                 "-f", "-", payload=rendered)

    def ready(self, namespace, resource):
        self.run("-n", namespace, "rollout", "status", resource, "--timeout=240s")


def namespace(name):
    return {"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": name}}


def resource(kind, name, data, namespace="podpond-system"):
    return {"apiVersion": "v1", "kind": kind, "metadata": {"name": name, "namespace": namespace},
            ("stringData" if kind == "Secret" else "data"): data}


def credential(directory, name):
    path = directory / name
    try:
        with path.open("x", encoding="ascii") as handle:
            handle.write(secrets.token_hex(32))
    except FileExistsError:
        pass
    value = path.read_text(encoding="ascii").strip()
    if len(value) != 64 or any(char not in "0123456789abcdef" for char in value):
        raise SystemExit(f"Invalid local credential file {name}")
    return value


def foundation(cluster, values):
    cluster.apply(*(namespace(name) for name in ("podpond-system", "demo-app", "monitoring")))
    cluster.apply(resource("Secret", "podpond-storage", {
        "POSTGRES_PASSWORD": values["postgres"], "REDIS_PASSWORD": values["redis"],
    }))
    cluster.files("storage-policy.yaml", "data-services.yaml")
    cluster.ready("podpond-system", "statefulset/podpond-postgres")
    cluster.ready("podpond-system", "statefulset/podpond-redis")


def rule(cidr, port):
    address = ipaddress.ip_address(cidr)
    return {"to": [{"ipBlock": {"cidr": f"{address}/{address.max_prefixlen}"}}],
            "ports": [{"protocol": "TCP", "port": port}]}


def pod_rule(namespace_name, labels, port):
    return {
        "to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": namespace_name}},
                "podSelector": {"matchLabels": labels}}],
        "ports": [{"protocol": "TCP", "port": port}],
    }


def policy(name, labels, **spec):
    return {"apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
            "metadata": {"name": name, "namespace": "podpond-system"},
            "spec": {"podSelector": labels, **spec}}


def cluster_ip(cluster, namespace_name, service):
    return cluster.get("-n", namespace_name, "service", service)["spec"]["clusterIP"]


def network(cluster):
    gateway = cluster_ip(cluster, "kube-system", "podpond-private-traefik")
    worker_gateway = cluster_ip(cluster, "kube-system", "podpond-worker-https")
    api_service = cluster_ip(cluster, "default", "kubernetes")
    endpoints = cluster.get("-n", "default", "endpointslices", "-l", "kubernetes.io/service-name=kubernetes")
    kube_api = [rule(api_service, 443)]
    for item in endpoints["items"]:
        for port in item["ports"]:
            for endpoint in item["endpoints"]:
                kube_api.extend(rule(address, port["port"]) for address in endpoint["addresses"])
    if len(kube_api) == 1:
        raise SystemExit("Could not identify a Kubernetes API endpoint")
    dns = pod_rule("kube-system", {"k8s-app": "kube-dns"}, 53)
    dns["ports"].insert(0, {"protocol": "UDP", "port": 53})
    traefik = {"app.kubernetes.io/name": "traefik",
               "app.kubernetes.io/instance": "podpond-private-kube-system"}
    storage = [pod_rule("podpond-system", {"app": app}, port)
               for app, port in (("podpond-postgres", 5432), ("podpond-redis", 6379))]
    cluster.apply(
        policy("podpond-api-private-ingress", {"matchLabels": {"app": "podpond-api"}},
               policyTypes=["Ingress"],
               ingress=[{"from": pod_rule("kube-system", traefik, 8000)["to"],
                         "ports": [{"protocol": "TCP", "port": 8000}]}]),
        policy("podpond-api-and-executor-egress",
               {"matchExpressions": [{"key": "app", "operator": "In", "values": ["podpond-api", "podpond-action-executor"]}]},
               policyTypes=["Egress"], egress=[dns, *storage, *kube_api]),
        policy("podpond-api-integrations-egress", {"matchLabels": {"app": "podpond-api"}},
               policyTypes=["Egress"], egress=[
                   pod_rule("podpond-system", {"app": "podpond-action-executor"}, 8001),
                   pod_rule("monitoring", {"app": "podpond-prometheus"}, 9090),
                   pod_rule("kube-system", traefik, 8445), rule(gateway, 28443),
               ]),
        policy("podpond-worker-network", {"matchLabels": {"app": "podpond-norma-worker"}},
               policyTypes=["Ingress", "Egress"], ingress=[], egress=[
                   dns, pod_rule("kube-system", traefik, 8444), rule(worker_gateway, 443),
               ]),
    )


def platform(cluster, values, runtime):
    ca = (runtime / "gateway" / "ca.pem").read_text(encoding="ascii")
    cluster.apply(
        resource("Secret", "podpond-api", {
            "PODPOND_DATABASE_URL": f'postgresql+asyncpg://podpond:{values["postgres"]}@podpond-postgres:5432/podpond',
            "PODPOND_REDIS_URL": f'redis://:{values["redis"]}@podpond-redis:6379/0',
            "PODPOND_OIDC_ISSUER": ISSUER, "PODPOND_OIDC_AUDIENCE": "podpond-api",
            "PODPOND_ALERTMANAGER_TOKEN": values["alertmanager"],
            "PODPOND_WORKER_TOKEN": values["worker"], "PODPOND_MODEL_RELAY_TOKEN": values["model"],
            "PODPOND_EXECUTOR_PREVIEW_URL": "http://podpond-action-executor:8001",
            "PODPOND_EXECUTOR_SHARED_TOKEN": values["executor"],
            "PODPOND_PROMETHEUS_URL": "http://podpond-prometheus.monitoring.svc:9090",
        }),
        resource("Secret", "podpond-worker", {"PODPOND_WORKER_TOKEN": values["worker"],
                                             "PODPOND_MODEL_RELAY_TOKEN": values["model"]}),
        resource("ConfigMap", "podpond-worker", {"control-api-url": WORKER,
                                               "model-relay-url": WORKER + "/api/v1/relay/v1"}),
        resource("ConfigMap", "podpond-upstream-ca", {"ca-bundle.pem": ca}),
        resource("ConfigMap", "podpond-worker-ca", {"ca.crt": ca}),
        resource("Secret", "podpond-alertmanager-webhook", {"token": values["alertmanager"], "ca.crt": ca}, "monitoring"),
    )
    network(cluster)
    for phase, deployment in (("api", "podpond-api"), ("watchdog", "podpond-watchdog"),
                              ("executor", "podpond-action-executor"), ("worker", "podpond-norma-worker")):
        cluster.phase(phase)
        cluster.ready("podpond-system", f"deployment/{deployment}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["foundation", "platform"])
    parser.add_argument("--runtime", type=Path, default=Path(os.environ["LOCALAPPDATA"]) / "PodPond" / "runtime")
    args = parser.parse_args()
    runtime = args.runtime.resolve()
    cluster = Cluster(runtime / "kubeconfig.yaml")
    directory = runtime / "credentials"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    values = {name: credential(directory, name) for name in (
        "postgres", "redis", "alertmanager", "worker", "model", "executor",
        "oidc-db-password", "oidc-operator-password",
    )}
    if args.phase == "foundation":
        foundation(cluster, values)
    else:
        platform(cluster, values, runtime)


if __name__ == "__main__":
    main()
