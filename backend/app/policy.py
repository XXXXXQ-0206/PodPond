"""Configurable policy bounds for observed Kubernetes workloads and remediations."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

_NAMESPACE_PATTERN = re.compile(r"^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$")


@dataclass(frozen=True)
class WorkloadRule:
    name: str
    aliases: tuple[str, ...] = ()
    allow_scale: bool = False
    min_replicas: int = 1
    max_replicas: int = 3
    allow_memory_limit: bool = False
    min_memory_mib: int = 128
    max_memory_mib: int = 2048
    allow_rollback: bool = False
    allow_recover_zero_replica: bool = False

    def supports(self, action_kind: str) -> bool:
        return {
            "scale": self.allow_scale,
            "increase_memory_limit": self.allow_memory_limit,
            "rollback_image": self.allow_rollback,
            "recover_redis": self.allow_recover_zero_replica,
        }.get(action_kind, False)


@dataclass(frozen=True)
class ClusterPolicy:
    namespace: str = "demo-app"
    workloads: dict[str, WorkloadRule] = field(default_factory=dict)

    @classmethod
    def default(cls) -> "ClusterPolicy":
        return cls(
            namespace="demo-app",
            workloads={
                "order-api": WorkloadRule(
                    name="order-api",
                    aliases=("订单服务",),
                    allow_scale=True,
                    min_replicas=1,
                    max_replicas=3,
                    allow_memory_limit=True,
                    min_memory_mib=128,
                    max_memory_mib=2048,
                    allow_rollback=True,
                ),
                "redis-store": WorkloadRule(
                    name="redis-store",
                    aliases=("redis",),
                    allow_recover_zero_replica=True,
                ),
            },
        )

    def alias_map(self) -> dict[str, str]:
        mapping: dict[str, str] = {}
        for workload in self.workloads.values():
            mapping[workload.name.lower()] = workload.name
            for alias in workload.aliases:
                cleaned = alias.strip().lower()
                if cleaned:
                    mapping.setdefault(cleaned, workload.name)
        return mapping

    def rule_for(self, deployment: str) -> WorkloadRule | None:
        return self.workloads.get(deployment)

    def supports(self, action_kind: str, deployment: str) -> bool:
        rule = self.rule_for(deployment)
        return rule is not None and rule.supports(action_kind)

    def deployments_for(self, action_kind: str) -> tuple[str, ...]:
        return tuple(rule.name for rule in self.workloads.values() if rule.supports(action_kind))

    def default_deployment(self, action_kind: str) -> str:
        candidates = self.deployments_for(action_kind)
        if not candidates:
            raise ValueError(f"No workload permits {action_kind} under the active cluster policy")
        return candidates[0]


def _rule_from_dict(item: dict[str, Any]) -> WorkloadRule:
    name = str(item["name"]).strip()
    if not name:
        raise ValueError("Workload rule name must not be empty")
    min_replicas = int(item.get("minReplicas", 1))
    max_replicas = int(item.get("maxReplicas", 3))
    min_memory = int(item.get("minMemoryMiB", 128))
    max_memory = int(item.get("maxMemoryMiB", 2048))
    if min_replicas < 0 or max_replicas < min_replicas or max_replicas > 20:
        raise ValueError("Invalid replica bounds in workload policy")
    if min_memory < 64 or max_memory < min_memory or max_memory > 16384:
        raise ValueError("Invalid memory bounds in workload policy")
    aliases = tuple(str(alias).strip() for alias in item.get("aliases", ()) if str(alias).strip())
    return WorkloadRule(
        name=name,
        aliases=aliases,
        allow_scale=bool(item.get("allowScale", False)),
        min_replicas=min_replicas,
        max_replicas=max_replicas,
        allow_memory_limit=bool(item.get("allowMemoryLimit", False)),
        min_memory_mib=min_memory,
        max_memory_mib=max_memory,
        allow_rollback=bool(item.get("allowRollback", False)),
        allow_recover_zero_replica=bool(item.get("allowRecoverZeroReplica", False)),
    )


def load_policy(path: str | None = None) -> ClusterPolicy:
    configured = path or os.environ.get("PODPOND_POLICY_FILE", "").strip()
    if not configured:
        return ClusterPolicy.default()
    source = Path(configured).resolve(strict=True)
    document = json.loads(source.read_text(encoding="utf-8"))
    if not isinstance(document, dict):
        raise ValueError("PodPond policy file must be a JSON object")
    namespace = str(document.get("namespace", "demo-app")).strip()
    if not _NAMESPACE_PATTERN.fullmatch(namespace):
        raise ValueError("Invalid policy namespace")
    raw_workloads = document.get("workloads")
    if not isinstance(raw_workloads, list) or not raw_workloads:
        raise ValueError("Policy workloads must be a non-empty array")
    rules = {}
    for entry in raw_workloads:
        if not isinstance(entry, dict):
            raise ValueError("Policy workload entry must be an object")
        rule = _rule_from_dict(entry)
        rules[rule.name] = rule
    return ClusterPolicy(namespace=namespace, workloads=rules)
