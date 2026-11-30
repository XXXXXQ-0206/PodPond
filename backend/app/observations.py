from typing import Literal

ObservationKind = Literal["readiness", "events", "logs", "rollout", "endpoints", "metrics"]
LEGACY_OBSERVATIONS = frozenset({"readiness", "events", "logs"})
OBSERVATION_TOOLS = {
    "readiness": "list_pod_readiness",
    "events": "list_k8s_events",
    "logs": "tail_pod_logs",
    "rollout": "inspect_deployment_rollout",
    "endpoints": "inspect_service_endpoints",
    "metrics": "query_workload_metrics",
}
