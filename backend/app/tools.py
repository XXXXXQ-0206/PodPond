from app.observations import OBSERVATION_TOOLS
from app.policy import ClusterPolicy, load_policy


READ_TOOLS = (
    ("readiness", "Pod 就绪诊断", "查看工作负载的容器就绪、重启次数、异常状态和镜像。", "kubernetes"),
    ("events", "Kubernetes 事件", "查看工作负载、所属 ReplicaSet 及 Pod 的关联事件。", "kubernetes"),
    ("logs", "容器日志取样", "读取目标工作负载容器近期的脱敏日志。", "kubernetes"),
    ("rollout", "发布与版本历史", "查看 Deployment 发布进度、当前镜像和所属 ReplicaSet 版本。", "kubernetes"),
    ("endpoints", "服务与后端端点", "查看 Service 端口以及 EndpointSlice 中的后端就绪状态。", "kubernetes"),
    ("metrics", "工作负载指标", "查看最近十分钟的 CPU、内存和可用的 HTTP 错误率。", "prometheus"),
)
RUNNABLE = {OBSERVATION_TOOLS[kind]: (kind, label) for kind, label, _, _ in READ_TOOLS}

AGENT_PRIMARY_TOOLS = (
    ("read_file", "读取文件", "分页读取受控工作区中的部署 YAML、脚本与运维 Runbook 文档（自动屏蔽敏感目录）。", "workspace", "read", "always", None),
    ("write_file", "写入文件", "在受控工作区写入诊断脚本、清单草稿或复盘报告，受目录白名单与策略校验约束。", "workspace", "guarded", "always", None),
    ("edit_file", "局部编辑文件", "按精确锚点块对工作区 YAML 配置或脚本执行局部替换，并输出前后 Diff 预览。", "workspace", "guarded", "always", None),
    ("list_directory", "浏览目录", "列出受控工作区与部署目录的层级结构、文件体积及更新时间。", "workspace", "read", "always", None),
    ("search_files", "检索文件内容", "跨工作区清单与归档日志按正则表达式或通配符检索关键字及报错模式。", "workspace", "read", "always", None),
    ("run_sandbox_command", "执行沙箱命令", "在隔离只读 Worktree 沙箱内执行限时排查命令，禁止修改线上集群凭证。", "terminal", "approval", "approvals", "变更执行器未配置"),
)
AGENT_EXTENDED_TOOLS = (
    ("read_k8s_manifest", "读取集群 YAML", "读取目标 Deployment、Service 或 ConfigMap 的脱敏结构化 YAML 定义。", "kubernetes", "read", "cluster", "K3s 观测服务未连接"),
    ("preview_dry_run_diff", "预览 Dry-Run Diff", "通过 K8s Server-Side Dry-Run 预览资源变更前后的精确 YAML Diff 差异。", "policy", "read", "approvals", "变更执行器未配置"),
    ("read_incident_memory", "检索历史经验", "按告警指纹检索历史相似事故的已验证根因结论、经验条目与排障手册。", "policy", "read", "always", None),
    ("write_postmortem_note", "写入复盘档案", "将本轮工具观测证据链、审批决策流水与根因总结结构化持久化为复盘文档。", "spill", "guarded", "always", None),
)


def capability(tool_id, label, description, source, risk, enabled, disabled_reason, **fields):
    return {
        "id": tool_id, "label": label, "description": description, "source": source, "risk": risk,
        "state": "available" if enabled else "unavailable",
        **({"reason": disabled_reason} if not enabled else {}), **fields,
    }


def _target_summary(policy: ClusterPolicy, kind: str, fallback: str) -> str:
    names = policy.deployments_for(kind)
    return " / ".join(names) if names else fallback


def _mcp_schema(input_schema: dict | None) -> dict[str, str] | None:
    if not isinstance(input_schema, dict):
        return None
    properties = input_schema.get("properties")
    if not isinstance(properties, dict) or not properties:
        return None
    out: dict[str, str] = {}
    for key, spec in list(properties.items())[:8]:
        if isinstance(spec, dict) and isinstance(spec.get("type"), str):
            out[str(key)] = spec["type"]
        else:
            out[str(key)] = "any"
    return out


def catalog(
    cluster, metrics, approvals, agent_team_enabled=False,
    *, policy: ClusterPolicy | None = None, mcp_tools: list[dict] | tuple[dict, ...] = (),
):
    active = policy or load_policy()
    scale_names = _target_summary(active, "scale", "无可用扩容工作负载")
    scale_rule = active.rule_for(active.deployments_for("scale")[0]) if active.deployments_for("scale") else None
    scale_bounds = (
        f"{scale_rule.min_replicas}–{scale_rule.max_replicas} 个副本"
        if scale_rule else "策略允许范围内的副本数"
    )
    if scale_rule and (scale_rule.min_replicas, scale_rule.max_replicas) == (1, 3):
        scale_bounds = "2 或 3 个副本"
    mem_names = _target_summary(active, "increase_memory_limit", "目标工作负载")
    rollback_names = _target_summary(active, "rollback_image", "目标工作负载")
    recover_names = _target_summary(active, "recover_redis", "有状态依赖")

    availability = {
        "always": True,
        "cluster": cluster,
        "approvals": approvals is not None,
    }
    tools = [
        capability(tool_id, label, description, source, risk, availability[gate], disabled_reason)
        for tool_id, label, description, source, risk, gate, disabled_reason in AGENT_PRIMARY_TOOLS
    ]
    tools.extend(
        capability(OBSERVATION_TOOLS[kind], label, description, source, "read",
                   cluster and (kind != "metrics" or metrics),
                   "Prometheus 尚未配置" if cluster else "K3s 观测服务未连接", observation=kind)
        for kind, label, description, source in READ_TOOLS
    )
    tools.extend(
        capability(tool_id, label, description, source, risk, availability[gate], disabled_reason)
        for tool_id, label, description, source, risk, gate, disabled_reason in AGENT_EXTENDED_TOOLS
    )
    tools.extend((
        capability("dispatch_worker_thread", "派发诊断任务", "在独立 Worker 上执行指定范围的诊断事务。",
                   "router", "dispatch", cluster, "K3s 观测服务未连接"),
        capability(
            "delegate_sre_team", "delegate_sre_team",
            "基于已分配的只读观测并行运行现象诊断与恢复复核两个子智能体。子智能体不具备集群操作工具。",
            "router", "dispatch", agent_team_enabled,
            "Norma Worker 或本机模型中继未配置",
        ),
        capability("query_spill_log", "查看原始日志", "按事务中的日志引用分页读取脱敏日志。",
                   "spill", "read", True, None),
        capability("k8s_scale_deployment", "工作负载扩容", f"为 {scale_names} 预览 {scale_bounds}并在批准后执行。",
                   "kubernetes", "approval", approvals is not None and bool(active.deployments_for("scale")), "变更执行器未配置",
                   traceNames=["k8s_scale_deployment"]),
        capability("k8s_rollout_deployment", "回滚发布版本", f"为 {rollback_names} 预览上一个部署镜像并在批准后执行。",
                   "kubernetes", "approval", bool(approvals and approvals.remediation and active.deployments_for("rollback_image")), "修复执行器未配置"),
        capability("k8s_patch_resources", "调整内存限制", f"为 {mem_names} 预览内存上限并在批准后执行。",
                   "kubernetes", "approval", bool(approvals and approvals.remediation and active.deployments_for("increase_memory_limit")), "修复执行器未配置"),
        capability("recover_redis", "恢复依赖副本", f"预览将 {recover_names} 从零副本恢复至一个副本。",
                   "kubernetes", "approval", bool(approvals and approvals.remediation and active.deployments_for("recover_redis")), "修复执行器未配置"),
        capability("verify_cluster_health", "变更后健康复查", "在获准的变更执行后核对工作负载就绪状态。",
                   "policy", "read", approvals is not None, "变更执行器未配置"),
    ))
    for item in mcp_tools:
        server_id = item.get("serverId")
        server_name = item.get("serverName") or server_id
        tool_name = item.get("name")
        if not server_id or not tool_name:
            continue
        schema = _mcp_schema(item.get("inputSchema"))
        tools.append(capability(
            f"mcp:{server_id}:{tool_name}",
            f"{tool_name}（{server_name}）",
            item.get("description") or f"桌面端 {server_name} 提供的只读 MCP 工具。",
            "mcp",
            "read",
            True,
            None,
            mcpServerId=server_id,
            mcpServerName=server_name,
            mcpToolName=tool_name,
            **({"schema": schema} if schema else {}),
        ))
    return tools
