"""Read-only production acceptance checks for an explicitly selected PodPond K3s cluster."""

import argparse
import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import subprocess
import sys
from urllib.parse import urlsplit


SYSTEM = "podpond-system"
DEMO = "demo-app"
API = "podpond-api"
OBSERVER = "podpond-observer"
EXECUTOR = "podpond-action-executor"
WORKER = "podpond-norma-worker"
WATCHDOG = "podpond-watchdog"
TIMEOUT = 8
REVISION = "deployment.kubernetes.io/revision"
TOKEN_ENV = "PODPOND_PREFLIGHT_OPERATOR_TOKEN"
SNAPSHOT_LIMIT = 16 * 1024 * 1024


class CheckFailed(Exception):
    pass


def require(condition, detail):
    if not condition:
        raise CheckFailed(detail)


def without_proxies():
    return {key: value for key, value in os.environ.items()
            if key.lower() not in {"http_proxy", "https_proxy", "all_proxy", "no_proxy", TOKEN_ENV.lower()}}


class Cluster:
    def __init__(self, kubeconfig, context):
        self.command = ["kubectl", "--kubeconfig", str(kubeconfig), "--context", context,
                        f"--request-timeout={TIMEOUT}s"]
        self.env = without_proxies()

    def run(self, *args):
        try:
            return subprocess.run([*self.command, *args], env=self.env,
                                  capture_output=True, text=True, timeout=TIMEOUT + 3)
        except FileNotFoundError:
            raise CheckFailed("kubectl is unavailable") from None
        except OSError:
            raise CheckFailed("kubectl could not be started") from None
        except subprocess.TimeoutExpired:
            raise CheckFailed("kubectl timed out") from None

    def read_json(self, *args):
        result = self.run(*args)
        if result.returncode:
            error = result.stderr.lower()
            if "forbidden" in error:
                raise CheckFailed("the context lacks access to read this resource or endpoint")
            if "notfound" in error or "not found" in error:
                raise CheckFailed("resource or endpoint is missing")
            if "certificate" in error or "x509" in error:
                raise CheckFailed("Kubernetes API TLS verification failed")
            raise CheckFailed("kubectl could not read the selected resource or endpoint")
        try:
            return json.loads(result.stdout)
        except ValueError:
            raise CheckFailed("Kubernetes returned a non-JSON response") from None

    def resource(self, kind, name, namespace=None):
        scope = ("-n", namespace) if namespace else ()
        resource = self.read_json(*scope, "get", kind, name, "-o", "json")
        require(resource.get("kind", "").lower() == kind and resource.get("metadata", {}).get("name") == name and
                resource.get("metadata", {}).get("namespace") == namespace,
                "the returned resource does not have the expected kind, name or namespace")
        return resource

    def permission(self, account, namespace, verb, resource, expected, *, subresource=None):
        command = ["-n", namespace, "auth", "can-i", verb, resource,
                   "--as", f"system:serviceaccount:{SYSTEM}:{account}",
                   "--as-group", "system:serviceaccounts", "--as-group", f"system:serviceaccounts:{SYSTEM}",
                   "--as-group", "system:authenticated"]
        if subresource:
            command.extend(["--subresource", subresource])
        result = self.run(*command)
        answer = result.stdout.strip()
        require(answer in {"yes", "no"}, "permission review failed; the context must be able to impersonate the service account and groups")
        require((answer == "yes") == expected, f"{verb} {resource} in {namespace} was {answer}")


def check_server(cluster):
    result = cluster.read_json("version", "-o", "json")
    version = result.get("serverVersion", {}).get("gitVersion", "")
    require("+k3s" in version, "the selected server did not report a K3s version")


def ready_workload(cluster, kind, name):
    resource = cluster.resource(kind, name, SYSTEM)
    metadata, spec, status = (resource[key] for key in ("metadata", "spec", "status"))
    replicas = spec.get("replicas", 1)
    require(replicas > 0, "the workload is scaled to zero")
    require(status.get("observedGeneration", 0) >= metadata["generation"] and
            status.get("updatedReplicas", 0) == replicas and status.get("readyReplicas", 0) == replicas,
            "the current workload generation is not fully updated and ready")
    if kind == "deployment":
        require(status.get("availableReplicas", 0) == replicas, "current replicas are not available")
    else:
        require(status.get("currentRevision") == status.get("updateRevision"), "StatefulSet revision has not converged")
    return resource


def verify_pod_identity(spec, account, *, live=False):
    token_sources = (source for item in spec.get("volumes", [])
                     for source in item.get("projected", {}).get("sources", []))
    has_token = any("serviceAccountToken" in source for source in token_sources)
    if account:
        require(spec.get("serviceAccountName") == account and spec.get("automountServiceAccountToken") is not False,
                "the workload does not use the required service account")
        if live:
            require(has_token, "the required service account token is not projected in the running Pod")
        return
    require(spec.get("automountServiceAccountToken") is False, "service account token automount is allowed")
    require(not has_token, "a service account token volume is projected")


def verify_deployment(cluster, name, account):
    deployment = ready_workload(cluster, "deployment", name)
    spec = deployment["spec"]
    template = spec["template"]["spec"]
    verify_pod_identity(template, account)
    require(any(item.get("readinessProbe", {}).get("httpGet", {}).get("path") == "/health/ready"
                for item in template.get("containers", [])), "the workload has no expected HTTP readiness probe")
    if name == API:
        container = next((item for item in template.get("containers", []) if item["name"] == "api"), {})
        env = {item["name"]: item.get("value") for item in container.get("env", [])}
        require(env.get("PODPOND_ENVIRONMENT") == "production" and env.get("PODPOND_CLUSTER_MODE") == "in_cluster",
                "the API is not running in production and in-cluster mode")
        require(env.get("PODPOND_EMBEDDED_WATCHDOG", "").lower() == "false",
                "the API is not configured for a standalone Watchdog")
    labels = spec.get("selector", {}).get("matchLabels", {})
    require(bool(labels) and not spec["selector"].get("matchExpressions"), "the Deployment has an unsupported Pod selector")
    selector = ",".join(f"{key}={value}" for key, value in sorted(labels.items()))
    deployment_uid = deployment["metadata"]["uid"]
    replica_sets = cluster.read_json("-n", SYSTEM, "get", "rs", "-l", selector, "-o", "json")["items"]
    owner_ids = {row["metadata"]["uid"] for row in replica_sets if controlled_by(row, deployment_uid)}
    pods = cluster.read_json("-n", SYSTEM, "get", "pods", "-l", selector, "-o", "json")["items"]
    current = [pod for pod in pods if not pod["metadata"].get("deletionTimestamp")
               and any(controlled_by(pod, owner_id) for owner_id in owner_ids)]
    require(len(current) == spec.get("replicas", 1), "the expected number of owned running Pods is not present")
    for pod in current:
        require(any(item.get("type") == "Ready" and item.get("status") == "True"
                    for item in pod["status"].get("conditions", [])), "an owned Pod is not ready")
        verify_pod_identity(pod["spec"], account, live=True)
    return len(current)


def controlled_by(resource, uid):
    return any(ref.get("controller") and ref.get("uid") == uid
               for ref in resource["metadata"].get("ownerReferences", []))


def demo_deployment(cluster, name):
    deployment = cluster.resource("deployment", name, DEMO)
    require(not deployment["metadata"].get("deletionTimestamp") and not deployment["spec"].get("paused"),
            "the Deployment is paused or terminating")
    return deployment


def order_container(workload):
    containers = workload["spec"]["template"]["spec"]["containers"]
    matching = [container for container in containers if container.get("name") == "order-api"]
    require(len(matching) == 1 and bool(matching[0].get("image")), "expected one initialized order-api container")
    return matching[0]


def revision(workload):
    number = workload["metadata"].get("annotations", {}).get(REVISION, "")
    return int(number) if isinstance(number, str) and re.fullmatch(r"[0-9]{1,20}", number) else 0


def verify_order_api(cluster):
    deployment = demo_deployment(cluster, "order-api")
    current = order_container(deployment)
    require(deployment["spec"].get("replicas", 1) >= 1, "order-api must have a desired replica")
    require(bool(current.get("resources", {}).get("limits", {}).get("memory")),
            "the order-api container has no explicit memory limit")
    deployment_revision = revision(deployment)
    require(deployment_revision > 1, "the Deployment has no previous revision")
    history = cluster.read_json("-n", DEMO, "get", "rs", "-o", "json")["items"]
    owned = [item for item in history if controlled_by(item, deployment["metadata"]["uid"])]
    live = [item for item in owned if revision(item) == deployment_revision]
    require(len(live) == 1 and order_container(live[0])["image"] == current["image"],
            "the current Deployment image has no unique matching owned ReplicaSet")
    previous = max((revision(item) for item in owned if revision(item) < deployment_revision), default=0)
    prior = [item for item in owned if revision(item) == previous]
    require(previous > 0 and len(prior) == 1, "the Deployment has no unique owned ReplicaSet for its previous revision")
    if order_container(prior[0])["image"] == current["image"]:
        print("INFO order-api retains its previous revision with the same image. Image rollback is currently inapplicable.")


def verify_data(cluster, name):
    workload = ready_workload(cluster, "statefulset", name)
    verify_pod_identity(workload["spec"]["template"]["spec"], None)
    service = cluster.resource("service", name, SYSTEM)
    require(service["spec"].get("type") == "ClusterIP" and service["spec"].get("clusterIP") == "None",
            "bundled storage must use its expected headless ClusterIP Service")


def verify_api_ready(cluster):
    service = cluster.resource("service", API, SYSTEM)
    require(service["spec"].get("type") == "ClusterIP" and not service["spec"].get("externalIPs"),
            "the API Service is exposed outside its ClusterIP")
    response = cluster.read_json("get", "--raw", f"/api/v1/namespaces/{SYSTEM}/services/http:{API}:http/proxy/health/ready")
    for dependency in ("cluster", "database", "redis"):
        require(response.get("checks", {}).get(dependency) == "ok", f"the API's {dependency} check did not pass")
    require(response.get("status") == "ok", "the API reports degraded or unready status")


@dataclass(frozen=True)
class Gateway:
    host: str
    port: int

    @classmethod
    def from_url(cls, url):
        try:
            address = urlsplit(url)
            if (address.scheme != "https" or not address.hostname or address.username is not None
                    or address.password is not None or address.query or address.fragment
                    or address.path not in {"", "/", "/api/v1", "/api/v1/"}):
                raise ValueError
            return cls(address.hostname, address.port or 443)
        except ValueError:
            raise argparse.ArgumentTypeError("supply a private HTTPS origin or its /api/v1 base URL") from None


class DirectHTTPS(http.client.HTTPSConnection):
    def __init__(self, gateway, context, connect_address):
        super().__init__(gateway.host, gateway.port, timeout=TIMEOUT, context=context)
        self.connect_address = connect_address

    def connect(self):
        transport = socket.create_connection((self.connect_address or self.host, self.port), self.timeout)
        try:
            self.sock = self._context.wrap_socket(transport, server_hostname=self.host)
        except (OSError, ValueError):
            transport.close()
            raise


def https_request(gateway, context, connect_address, method, path, expected, *, payload=None, token=None, upgrade=False):
    connection = DirectHTTPS(gateway, context, connect_address)
    try:
        # Invalid Worker identity prevents claiming a task if a gateway loses its auth check.
        body = json.dumps(payload or {}) if method == "POST" else None
        headers = {"Content-Type": "application/json", "X-PodPond-Worker": "."} if body is not None else {}
        if token is not None:
            headers["Authorization"] = "Bearer " + token
        if upgrade:
            # Omitting the relay subprotocol forces rejection before any WebSocket frames can be sent.
            headers.update({
                "Connection": "Upgrade",
                "Upgrade": "websocket",
                "Sec-WebSocket-Version": "13",
                "Sec-WebSocket-Key": base64.b64encode(os.urandom(16)).decode("ascii"),
            })
        connection.request(method, "/api/v1" + path, body, headers)
        with connection.getresponse() as response:
            require(response.status == expected, f"expected HTTP {expected}; got HTTP {response.status}")
            if token is not None:
                data = response.read(SNAPSHOT_LIMIT + 1)
                require(len(data) <= SNAPSHOT_LIMIT, "the Console snapshot exceeded 16 MiB")
                return json.loads(data)
    except ssl.SSLCertVerificationError:
        raise CheckFailed("TLS hostname or trust validation failed") from None
    except (OSError, http.client.HTTPException):
        raise CheckFailed("HTTPS connection failed or timed out") from None
    finally:
        connection.close()


def verify_worker_heartbeats(gateway, context, connect_address, token, expected):
    snapshot = https_request(gateway, context, connect_address, "GET", "/console/snapshot", 200, token=token)
    now = datetime.now(timezone.utc)
    fresh = set()
    for row in snapshot["watchdogLogs"]:
        worker = row.get("worker", "")
        if not re.fullmatch(r"Norma-[0-9a-f]{16}", worker) or row.get("status") not in {"IDLE", "RUNNING"}:
            continue
        heartbeat = datetime.fromisoformat(row["time"].replace("Z", "+00:00"))
        if heartbeat.tzinfo is not None and -5 <= (now - heartbeat).total_seconds() <= 45:
            fresh.add(worker)
    require(len(fresh) >= expected, f"expected {expected} Norma identities, observed {len(fresh)} within 45 seconds")


PERMISSIONS = (
    (OBSERVER, DEMO, "get", "pods", True, None),
    (OBSERVER, DEMO, "list", "pods", True, None),
    (OBSERVER, DEMO, "list", "events", True, None),
    (OBSERVER, DEMO, "list", "replicasets.apps", True, None),
    (OBSERVER, DEMO, "list", "deployments.apps", True, None),
    (OBSERVER, DEMO, "get", "services/order-api", True, None),
    (OBSERVER, DEMO, "list", "endpointslices.discovery.k8s.io", True, None),
    (OBSERVER, DEMO, "get", "deployments.apps/order-api", True, None),
    (OBSERVER, DEMO, "get", "pods", True, "log"),
    (OBSERVER, DEMO, "patch", "deployments.apps/order-api", False, None),
    (OBSERVER, DEMO, "patch", "deployments.apps/order-api", False, "scale"),
    (OBSERVER, DEMO, "patch", "endpointslices.discovery.k8s.io", False, None),
    (OBSERVER, DEMO, "list", "secrets", False, None),
    (OBSERVER, SYSTEM, "list", "pods", False, None),
    (OBSERVER, SYSTEM, "list", "deployments.apps", False, None),
    (OBSERVER, SYSTEM, "get", "services/podpond-api", False, None),
    (OBSERVER, SYSTEM, "list", "endpointslices.discovery.k8s.io", False, None),
    (EXECUTOR, DEMO, "patch", "deployments.apps/order-api", True, None),
    (EXECUTOR, DEMO, "patch", "deployments.apps/order-api", True, "scale"),
    (EXECUTOR, DEMO, "patch", "deployments.apps/redis-store", True, "scale"),
    (EXECUTOR, DEMO, "patch", "deployments.apps/redis-store", False, None),
    (EXECUTOR, DEMO, "patch", "deployments.apps/podpond-scope-check", False, "scale"),
    (EXECUTOR, DEMO, "get", "deployments.apps/order-api", True, None),
    (EXECUTOR, DEMO, "get", "deployments.apps/order-api", True, "scale"),
    (EXECUTOR, DEMO, "get", "deployments.apps/redis-store", True, None),
    (EXECUTOR, DEMO, "list", "replicasets.apps", True, None),
    (EXECUTOR, DEMO, "list", "secrets", False, None),
    (EXECUTOR, SYSTEM, "patch", "deployments.apps/order-api", False, "scale"),
)

LEASE_BODY = {"taskId": "preflight-unleased", "leaseToken": "0" * 32}
ROUTES = (
    ("operator", "GET", "/auth/session", None),
    ("operator", "GET", "/events/stream", None),
    ("operator", "GET", "/benchmark/live", None),
    ("operator", "GET", "/policy/authorization", None),
    ("operator", "GET", "/notifications/webhook", None),
    ("operator", "POST", "/relay/session-ticket", None),
    ("alerts", "POST", "/webhooks/alertmanager", None),
    ("worker", "POST", "/internal/worker/claim", None),
    ("worker", "POST", "/internal/worker/heartbeat", LEASE_BODY),
    ("worker", "POST", "/internal/worker/progress", {
        **LEASE_BODY, "role": "diagnostician", "status": "running",
    }),
    ("worker", "POST", "/internal/worker/observe", {
        **LEASE_BODY, "namespace": DEMO, "target": "order-api", "observation": "readiness",
    }),
    ("worker", "POST", "/internal/worker/mcp/call", {
        **LEASE_BODY, "serverId": "mcp-probe", "toolName": "query_probe", "arguments": {},
    }),
    ("worker", "POST", "/internal/worker/complete", {
        **LEASE_BODY, "summary": "preflight", "usage": {"inputTokens": 0, "outputTokens": 0},
        "trace": [
            {"kind": "tool_call", "tool": "observe_demo_app", "arguments": {"observation": "readiness"}},
            {"kind": "observation", "tool": "observe_demo_app", "output": {}, "resourceRefs": []},
            {"kind": "summary", "text": "preflight"},
        ],
    }),
    ("worker", "POST", "/internal/worker/retry", LEASE_BODY),
    ("worker", "POST", "/relay/v1/chat/completions", None),
)
AUDIENCES = ("operator", "alerts", "worker")


def preflight(args):
    failures = 0

    def check(label, operation, *values, **options):
        nonlocal failures
        try:
            result = operation(*values, **options)
            print(f"PASS {label}")
            return result
        except CheckFailed as exc:
            failures += 1
            print(f"FAIL {label}: {exc}")
        except (KeyError, TypeError, AttributeError, ValueError):
            failures += 1
            print(f"FAIL {label}: unexpected resource shape")

    cluster = Cluster(args.kubeconfig, args.context)
    check("selected K3s server", check_server, cluster)
    if failures:
        return failures
    for namespace in (SYSTEM, DEMO):
        check(f"namespace/{namespace}", cluster.resource, "namespace", namespace)
    check("order-api Deployment, memory limit and owned ReplicaSet history", verify_order_api, cluster)
    check("redis-store Deployment allows remediation", demo_deployment, cluster, "redis-store")
    worker_count = None
    for name, account in ((API, OBSERVER), (EXECUTOR, EXECUTOR), (WORKER, None), (WATCHDOG, None)):
        count = check(f"ready Pods and identity for deployment/{name}", verify_deployment, cluster, name, account)
        if name == WORKER:
            worker_count = count
    for external, name in ((args.external_postgres, "podpond-postgres"), (args.external_redis, "podpond-redis")):
        if external:
            print(f"INFO {name} is external; validating its reachability in API readiness")
        else:
            check(f"ready statefulset and Service for {name}", verify_data, cluster, name)
    check("API readiness including PostgreSQL, Redis and K3s", verify_api_ready, cluster)

    for account, namespace, verb, resource, expected, subresource in PERMISSIONS:
        name = resource + (f" ({subresource})" if subresource else "")
        check(f"{account} can{' ' if expected else 'not '}{verb} {name} in {namespace}",
              cluster.permission, account, namespace, verb, resource, expected, subresource=subresource)

    try:
        context = ssl.create_default_context()
        if args.ca_bundle:
            context.load_verify_locations(cafile=args.ca_bundle)
    except (OSError, ValueError):
        print("FAIL gateway TLS trust: the optional CA bundle could not be loaded")
        return failures + 1

    for audience in AUDIENCES:
        gateway = getattr(args, audience + "_url")
        address = args.connect_to.get(gateway.host)
        for owner, method, path, payload in ROUTES:
            check(f"{audience} HTTPS {method} {path}", https_request,
                  gateway, context, address, method, path, 401 if owner == audience else 404, payload=payload)
        check(f"{audience} WSS /relay/session", https_request, gateway, context, address,
              "GET", "/relay/session", 403 if audience == "operator" else 404, upgrade=True)

    token = os.environ.get(TOKEN_ENV)
    if token is None:
        print(f"SKIP authenticated Norma heartbeat check ({TOKEN_ENV} is unset)")
    elif worker_count is not None:
        gateway = args.operator_url
        check("recent authenticated Norma heartbeats", verify_worker_heartbeats,
              gateway, context, args.connect_to.get(gateway.host), token, worker_count)
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kubeconfig", required=True, type=Path, help="explicit K3s kubeconfig path")
    parser.add_argument("--context", required=True, help="exact kubeconfig context name")
    for name in AUDIENCES:
        parser.add_argument(f"--{name}-url", required=True, type=Gateway.from_url, help=f"private {name} HTTPS origin")
    parser.add_argument("--ca-bundle", type=Path, help="optional private CA PEM appended to default trust")
    parser.add_argument("--connect-to", action="append", default=[], metavar="HOST=IP",
                        help="override the TCP address while preserving HTTPS Host and certificate validation")
    parser.add_argument("--external-postgres", action="store_true", help="check external PostgreSQL via API readiness")
    parser.add_argument("--external-redis", action="store_true", help="check external Redis via API readiness")
    args = parser.parse_args()
    if not args.kubeconfig.is_file() or not args.context.strip():
        parser.error("an existing kubeconfig and a nonempty context must be explicitly selected")
    args.kubeconfig = args.kubeconfig.resolve()
    token = os.environ.get(TOKEN_ENV)
    if token is not None and not re.fullmatch(r"[!-~]{1,16384}", token):
        parser.error(f"{TOKEN_ENV} must be a nonempty bearer token with no whitespace")
    gateway_hosts = {getattr(args, name + "_url").host for name in AUDIENCES}
    if len(gateway_hosts) != len(AUDIENCES):
        parser.error("operator, alerts and Worker each require a distinct hostname")
    mappings = {}
    for mapping in args.connect_to:
        host, _, address = mapping.partition("=")
        try:
            require(host in gateway_hosts and host not in mappings, "unknown or duplicate gateway hostname")
            mappings[host] = str(ipaddress.ip_address(address))
        except (ValueError, CheckFailed):
            parser.error("each --connect-to must map a configured gateway hostname to an IP address once")
    args.connect_to = mappings
    failures = preflight(args)
    print(f"Preflight {'failed: ' + str(failures) + ' checks' if failures else 'passed'}")
    return int(bool(failures))


if __name__ == "__main__":
    sys.exit(main())
