import re
from dataclasses import dataclass
from typing import Literal

from app.observations import ObservationKind
from app.policy import ClusterPolicy, load_policy

FOLLOW_UP_ERROR = "无法确定要跟进的事务，请在消息中指明工作负载或会话 ID。"
UNKNOWN_TARGET_ERROR = "没能定位要检查的工作负载，请确认名称。"
CLARIFY_ERROR = "还需要知道要检查哪个服务，以及你想查看什么。"
WORKLOAD_LIMIT_ERROR = "一次最多可分派 8 个工作负载，请拆成两条消息。"
TASK_LIMIT_ERROR = "一次最多可分派 8 项检查，请拆成两条消息。"
PREVIEW_ERROR = "要准备变更方案，请说明目标和变更内容。执行前需要在对话中审批。"
SCALE_COUNT_ERROR = "扩容预览需要明确指定 2 或 3 个副本。"
SCALE_TARGET_ERROR = "扩容预览目前支持 order-api，请先完成并定位该服务的诊断事务。"
MEMORY_LIMIT_ERROR = "内存上限预览需要明确指定 128 至 2048 MiB 之间的整数（如 768Mi 或 1Gi）。"
MEMORY_TARGET_ERROR = "内存调整预览目前支持 order-api，请先完成并定位该服务的诊断事务。"
ROLLBACK_TARGET_ERROR = "镜像回滚预览目前支持 order-api，请先完成并定位该服务的诊断事务。"
REDIS_TARGET_ERROR = "Redis 恢复预览目前支持 redis-store，请先完成并定位该服务的诊断事务。"
APPROVAL_ERROR = "请在对话中的审批卡片确认变更。"

ActionKind = Literal["scale", "increase_memory_limit", "rollback_image", "recover_redis"]

_FULL_WORKLOAD_CHECKS: tuple[ObservationKind, ...] = (
    "readiness", "events", "logs", "rollout", "endpoints", "metrics",
)
_CORE_CHECKS: tuple[ObservationKind, ...] = ("readiness", "events", "logs", "metrics")

_RESOURCE = re.compile(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", re.I | re.ASCII)
_SESSION = re.compile(r"(?<![a-z0-9-])T-(?:[a-f\d]{32}|\d{1,10})(?![a-z0-9-])", re.I | re.ASCII)
_FOLLOW_UP = re.compile(r"^(?:(?:请你?|帮我|麻烦|please\b)\s*)*(?:继续|接着|补充|跟进|再(?:查|看)|\b(?:follow[ -]?up|continue)\b)", re.I)
_REFERENCE = re.compile(r"(?:刚才|上一轮|上一次|上一个|这个|那个|当前|刚刚)(?:的)?(?:[那这][个项条次])?\s*(?:服务|工作负载|诊断|故障|事务|任务|检查|它)|\b(?:same service|(?:that|this|previous|last)\s+(?:service|workload|incident|task))\b", re.I)
_NAMESPACE = re.compile(r"命名空间|集群|全局|总体|整体|\b(?:namespace|cluster)\b", re.I)
_CHECK = re.compile(r"检查|查看|读取|核对|排查|排障|诊断|看(?:一?下|看)|\b(?:check|inspect|read|show|diagnose)\b", re.I)
_COMPREHENSIVE = re.compile(
    r"全面|综合|完整|彻底|全量|全方位|深入|全套|逐项|全部(?:信息|状态|指标|检查)?|(?:排查|诊断)(?:一下)?(?:根因|异常|故障|原因|问题)|"
    r"怎么了|怎么回事|什么问题|为什么(?:异常|报错|崩溃|重启|失败|挂了?|不通)|"
    r"\b(?:full|comprehensive|thorough|overall)\s+(?:check|inspect\w*|diagnos\w*|audit)|troubleshoot|root[- ]?cause\b",
    re.I,
)
_CLAUSE = re.compile(r"[\r\n，。；！？、,;!?]+|(?<=\w)\.(?=\s|$)|以及|和|及(?=\s)|并且|同时|\band\b|(?:并|再|接着)(?=检查|查看|读取|核对)", re.I)
_OBSERVATIONS: tuple[tuple[ObservationKind, re.Pattern], ...] = (
    ("logs", re.compile(r"日志|\blogs?\b", re.I)),
    ("events", re.compile(r"事件|\bevents?\b", re.I)),
    ("rollout", re.compile(r"发布|版本历史|回滚历史|\brollouts?\b|\b(?:release|rollback) history\b", re.I)),
    ("endpoints", re.compile(r"端点|\bendpoints?\b", re.I)),
    ("metrics", re.compile(r"指标|错误率|\b(?:metrics?|prometheus|cpu|qps)\b", re.I)),
    ("readiness", re.compile(r"就绪|健康|可用|重启次数|\b(?:readiness|ready|health|restart counts?)\b", re.I)),
)
_CHANGE = re.compile(
    r"扩容|扩到|扩至|缩容|回滚|退回|重启|修复|拉起|"
    r"(?:恢复|拉起|启动)(?:\s*[^，。；,.]{0,16})?(?:redis|副本)|"
    r"(?:变更|调整|调到|调成|调高|修改|提高|提升|调大|扩大|增加|设为|设置|改成|改为)(?:\s*[^，。；,.]{0,20})?(?:副本|内存|镜像|配额|配置|上限|限额)|"
    r"(?:副本|内存|镜像|配额|配置|上限|限额)(?:\s*[^，。；,.]{0,16})?(?:变更|调整|调到|调成|调高|修改|提高|提升|调大|扩大|增加|设为|设置|改成|改为)|"
    r"扩展副本|\b(?:scale|rollback|revert|restart|remediate|recover|restore|apply|patch)\b",
    re.I,
)
_CHANGE_HISTORY = re.compile(
    r"(?:扩容|缩容|回滚|重启|修复|变更)(?=次数|事件|历史|记录|日志)|"
    r"\b(?:scale|rollback|restart|patch)(?=\s+(?:counts?|events?|history|records?|logs?)\b)",
    re.I,
)
_SCALE = re.compile(r"扩容|扩到|扩至|扩展副本|(?:调整|调至|调到|改为|改成|设为|设成|增加).{0,6}副本|副本(?:数)?.{0,6}(?:调整|调至|调到|改为|改成|设为|设成|增至)|\bscale\b", re.I)
_MEMORY_ACTION = re.compile(r"内存|memory|\bram\b|\bmem\b", re.I)
_ROLLBACK = re.compile(r"回滚|退回|降级|\b(?:rollback|revert)\b", re.I)
_RECOVER_REDIS = re.compile(r"(?:恢复|拉起|重启|启动|recover|restore).{0,24}(?:redis|副本)|(?:redis).{0,24}(?:恢复|拉起|重启|启动|recover|restore)", re.I)
_PREVIEW = re.compile(r"预览|方案|提案|草案|准备|计划|生成|给出|\b(?:preview|proposal|plan|prepare|dry[ -]run)\b", re.I)
_APPROVE = re.compile(r"批准执行|审批通过|同意执行|立即执行|直接执行|\b(?:approve|apply)\b", re.I)
_PROHIBIT = re.compile(r"(?:不要|禁止|无需|别)\s*(?:扩容|扩到|扩至|执行|回滚|调整|修改|提高|恢复|拉起)|\b(?:do not|don't|never)\s+(?:scale|apply|rollback|patch|recover|restore)\b", re.I)
_UNSUPPORTED_CHANGE = re.compile(r"缩容|重启(?!\s*redis)|\b(?:scale down|restart)\b", re.I)
_COUNT_VALUE = r"[0-9]+|一|二|两|三|四|五|六|七|八|九|十"
_SCALE_COUNT = re.compile(rf"(?<![a-z0-9.\-])({_COUNT_VALUE})\s*(?:个\s*)?(?:副本|replicas?\b)", re.I)
_ALTERNATIVE_COUNT = re.compile(rf"(?:{_COUNT_VALUE})(?:\s*(?:个\s*)?(?:副本|replicas?))?\s*(?:或|或者|到|至|~|～|[-/]|\bor\b)\s*(?:{_COUNT_VALUE})\s*(?:个\s*)?(?:副本|replicas?\b)", re.I)
_MEMORY_VALUE = re.compile(r"(?<![a-z0-9.\-])(-?\d+(?:\.\d+)?)\s*(gi|mi|g|m)(?:b)?(?![a-z0-9])", re.I)
_MEMORY_RANGE = re.compile(r"\d+(?:\.\d+)?\s*(?:gi|mi|g|m)(?:b)?\s*(?:或|或者|到|至|~|～|[-/]|\bor\b)\s*\d+(?:\.\d+)?\s*(?:gi|mi|g|m)(?:b)?", re.I)
_ACTIVE = frozenset({"queued", "running", "pending_approval"})
_NO_DIAGNOSIS = frozenset({"diagnosis_failed", "observation_unavailable", "verification_failed"})
_NON_RESOURCE_TOKENS = frozenset({"read-only", "dry-run", "follow-up", "root-cause"})


class RouterMessageRejected(ValueError):
    pass


@dataclass(frozen=True)
class RouterTask:
    target: str
    observation: ObservationKind
    parent_id: str | None = None


@dataclass(frozen=True)
class RouterScalePreview:
    thread_id: str
    replicas: int


@dataclass(frozen=True)
class RouterActionPreview:
    kind: ActionKind
    thread_id: str
    replicas: int | None = None
    memory_mib: int | None = None
    deployment: str | None = None


def _target_inventory(
    snapshot: dict, namespace: str, policy: ClusterPolicy | None = None,
) -> tuple[list[dict], dict[str, str]]:
    active = policy or load_policy()
    pods = [pod for pod in snapshot["pods"] if pod.get("namespace") == namespace]
    threads = [thread for thread in snapshot["threads"] if thread.get("namespace") == namespace]
    targets = {pod["deployment"] for pod in pods} | {
        thread["target"] for thread in threads if thread.get("status") in _ACTIVE
    }
    aliases = {name.lower(): name for name in targets if name != namespace}
    aliases.update({pod["name"].lower(): pod["deployment"] for pod in pods if pod["deployment"] != namespace})
    for alias, deployment in active.alias_map().items():
        if deployment in targets:
            aliases.setdefault(alias, deployment)
    return threads, aliases


def _target_mentions(text: str, aliases: dict[str, str]) -> list[str]:
    matches = [(name.start(), name[0].lower()) for name in _RESOURCE.finditer(text)]
    for alias in aliases:
        if not alias.isascii() and (position := text.find(alias)) >= 0:
            matches.append((position, alias))
    return list(dict.fromkeys(aliases[name] for _, name in sorted(matches) if name in aliases))


def _session_ids(message: str) -> set[str]:
    return {match[0].lower() for match in _SESSION.finditer(message)}


def _has_unknown_resource(message: str, aliases: dict[str, str], namespace: str) -> bool:
    for match in _RESOURCE.finditer(message):
        name = match[0].lower()
        if ("-" in name or "." in name) and name not in aliases and name != namespace and name not in _NON_RESOURCE_TOKENS:
            if not _SESSION.fullmatch(name) and not name[0].isdigit():
                return True
    return False


def _observations(message: str) -> list[ObservationKind]:
    matches = sorted((match.start(), kind) for kind, pattern in _OBSERVATIONS for match in pattern.finditer(message))
    return list(dict.fromkeys(kind for _, kind in matches))


def _observations_per_target(
    message: str, aliases: dict[str, str], default_checks: tuple[ObservationKind, ...],
) -> dict[str, list[ObservationKind]]:
    result: dict[str, list[ObservationKind]] = {}
    pending: list[str] = []
    bound: list[str] = []
    inherited: list[ObservationKind] = []
    for clause in _CLAUSE.split(message):
        targets = _target_mentions(clause, aliases)
        observations = _observations(clause)
        if _CHECK.search(clause):
            for target in pending:
                result.setdefault(target, []).extend(inherited or list(default_checks))
            pending = []
        if targets:
            pending = list(dict.fromkeys([*pending, *targets]))
        if not observations:
            continue
        if pending:
            bound, pending = pending, []
            inherited = []
        if not bound:
            inherited.extend(observations)
        for target in bound:
            result.setdefault(target, []).extend(observations)
    for target in pending:
        result.setdefault(target, []).extend(inherited or list(default_checks))
    return result


def _recent_own_context(snapshot: dict, threads: list[dict], actor: str | None) -> tuple[bool, dict | None]:
    if actor is None:
        return False, None
    by_id = {thread["id"]: thread for thread in threads}
    for item in reversed(snapshot.get("routerTimeline", [])):
        if item.get("role") != "user" or item.get("actor") != actor:
            continue
        references = item.get("threadIds") or [item.get("threadId")]
        candidates = [by_id[reference] for reference in references if reference in by_id]
        if candidates and len(candidates) == len(references) and len({row["target"] for row in candidates}) == 1:
            primary = candidates[0]
            return True, by_id.get(primary.get("parentThreadId"), primary)
        # The latest turn can be ambiguous. Jumping across it would silently select an older incident.
        return True, None
    return False, None


def _context_thread(
    message: str, snapshot: dict, threads: list[dict], actor: str | None,
    selected_id: str | None, targets: list[str], *,
    preview_target: str | None = None,
) -> dict | None:
    ids = _session_ids(message)
    if len(ids) > 1 or len(targets) > 1:
        return None
    if ids:
        chosen = next((thread for thread in threads if thread["id"].lower() in ids), None)
        return chosen if chosen and (not targets or chosen["target"] == targets[0]) else None
    if selected_id:
        chosen = next((thread for thread in threads if thread["id"] == selected_id), None)
        if chosen and (not targets or chosen["target"] == targets[0]):
            return chosen
        if not targets:
            return None
    if not targets:
        has_recent, recent = _recent_own_context(snapshot, threads, actor)
        if has_recent or preview_target is not None or _REFERENCE.search(message):
            return recent
    candidates = [thread for thread in threads if not thread.get("parentThreadId") and (
        (thread.get("status") == "resolved" and thread.get("target") == preview_target) if preview_target else
        (thread.get("status") in _ACTIVE and (not targets or thread["target"] == targets[0]))
    )]
    return candidates[0] if len(candidates) == 1 else None


def _detected_action_kinds(action_text: str) -> list[ActionKind]:
    kinds: list[ActionKind] = []
    if _MEMORY_ACTION.search(action_text):
        kinds.append("increase_memory_limit")
    if _SCALE.search(action_text) and "increase_memory_limit" not in kinds:
        kinds.append("scale")
    elif _SCALE.search(action_text) and _SCALE_COUNT.search(action_text):
        kinds.append("scale")
    if _ROLLBACK.search(action_text):
        kinds.append("rollback_image")
    if _RECOVER_REDIS.search(action_text):
        kinds.append("recover_redis")
    return kinds


def is_action_preview_request(message: str) -> bool:
    action_text = _CHANGE_HISTORY.sub("", message)
    return bool(_PREVIEW.search(message) and _detected_action_kinds(action_text))


def is_scale_preview_request(message: str) -> bool:
    action_text = _CHANGE_HISTORY.sub("", message)
    return bool(_SCALE.search(action_text) and _PREVIEW.search(message))


def _resolved_preview_thread(
    message: str, snapshot: dict, namespace: str, *, actor: str | None,
    context_thread_id: str | None, expected_targets: tuple[str, ...], target_error: str,
    allow_pending_thread: bool = False,
    policy: ClusterPolicy | None = None,
) -> dict:
    active = policy or load_policy()
    threads, aliases = _target_inventory(snapshot, namespace, active)
    aliases.update(active.alias_map())
    targets = _target_mentions(message, aliases)
    if not expected_targets or _has_unknown_resource(message, aliases, namespace) or (
        targets and (len(targets) != 1 or targets[0] not in expected_targets)
    ):
        raise RouterMessageRejected(target_error)
    hint = targets[0] if targets else (expected_targets[0] if len(expected_targets) == 1 else None)
    chosen = _context_thread(message, snapshot, threads, actor, context_thread_id, targets, preview_target=hint)
    if chosen is None and not targets and len(expected_targets) > 1:
        allowed_status = {"resolved", "pending_approval"} if allow_pending_thread else {"resolved"}
        candidates = [
            item for item in threads
            if not item.get("parentThreadId")
            and item.get("target") in expected_targets
            and item.get("status") in allowed_status
            and (allow_pending_thread or not item.get("pendingApproval"))
            and item.get("outcome") not in _NO_DIAGNOSIS
        ]
        if len(candidates) == 1:
            chosen = candidates[0]
    allowed_status = {"resolved", "pending_approval"} if allow_pending_thread else {"resolved"}
    if (not chosen or chosen["target"] not in expected_targets or chosen.get("status") not in allowed_status
            or (not allow_pending_thread and chosen.get("pendingApproval"))
            or chosen.get("outcome") in _NO_DIAGNOSIS):
        raise RouterMessageRejected(target_error)
    return chosen


def _parse_memory_mib(message: str, *, min_mib: int = 128, max_mib: int = 2048) -> int:
    error_message = (
        MEMORY_LIMIT_ERROR
        if (min_mib, max_mib) == (128, 2048)
        else f"内存上限预览需要明确指定 {min_mib} 至 {max_mib} MiB 之间的整数。"
    )
    if _MEMORY_RANGE.search(message):
        raise RouterMessageRejected(error_message)
    values: set[int] = set()
    for match in _MEMORY_VALUE.finditer(message):
        raw_amount, unit = match[1], match[2].lower()
        amount = float(raw_amount)
        if amount <= 0:
            raise RouterMessageRejected(error_message)
        mib_float = amount * (1024 if unit.startswith("g") else 1)
        if not mib_float.is_integer():
            raise RouterMessageRejected(error_message)
        values.add(int(mib_float))
    if len(values) != 1:
        raise RouterMessageRejected(error_message)
    memory_mib = values.pop()
    if not min_mib <= memory_mib <= max_mib:
        raise RouterMessageRejected(error_message)
    return memory_mib


def _scale_count_bounds(policy: ClusterPolicy, deployments: tuple[str, ...]) -> tuple[int, int]:
    rules = [rule for name in deployments if (rule := policy.rule_for(name)) is not None]
    if not rules:
        return 2, 3
    low = min(rule.min_replicas + 1 for rule in rules)
    high = max(rule.max_replicas for rule in rules)
    return low, max(low, high)


def _memory_bounds(policy: ClusterPolicy, deployments: tuple[str, ...]) -> tuple[int, int]:
    rules = [rule for name in deployments if (rule := policy.rule_for(name)) is not None]
    if not rules:
        return 128, 2048
    return min(rule.min_memory_mib for rule in rules), max(rule.max_memory_mib for rule in rules)


def _target_error(default_error: str, deployments: tuple[str, ...], default_deployments: tuple[str, ...], label: str) -> str:
    if deployments == default_deployments:
        return default_error
    if not deployments:
        return f"当前集群策略未允许{label}。"
    return f"{label}目前支持 {', '.join(deployments)}，请先完成并定位该服务的诊断事务。"


def plan_action_preview(
    message: str, snapshot: dict, namespace: str, *, actor: str | None = None,
    context_thread_id: str | None = None,
    require_preview_keyword: bool = True,
    allow_pending_thread: bool = False,
    policy: ClusterPolicy | None = None,
) -> RouterActionPreview | None:
    if _APPROVE.search(message):
        raise RouterMessageRejected(APPROVAL_ERROR)
    action_text = _CHANGE_HISTORY.sub("", message)
    if not _CHANGE.search(action_text):
        return None
    if _PROHIBIT.search(message) or _UNSUPPORTED_CHANGE.search(action_text) or (
        require_preview_keyword and not _PREVIEW.search(message)
    ):
        raise RouterMessageRejected(PREVIEW_ERROR)

    kinds = _detected_action_kinds(action_text)
    if len(kinds) != 1:
        raise RouterMessageRejected(PREVIEW_ERROR)
    kind = kinds[0]
    active = policy or load_policy()

    if kind == "scale":
        deployments = active.deployments_for("scale")
        low, high = _scale_count_bounds(active, deployments)
        normalized = {"一": "1", "二": "2", "两": "2", "三": "3", "四": "4", "五": "5",
                      "六": "6", "七": "7", "八": "8", "九": "9", "十": "10"}
        counts = {normalized.get(match[1], match[1]) for match in _SCALE_COUNT.finditer(message)}
        allowed_strs = {str(n) for n in range(low, high + 1)}
        if len(counts) != 1 or not counts <= allowed_strs or _ALTERNATIVE_COUNT.search(message):
            raise RouterMessageRejected(
                SCALE_COUNT_ERROR if (low, high) == (2, 3) else f"扩容预览需要明确指定 {low} 至 {high} 个副本。"
            )
        desired = int(counts.pop())
        target_error = _target_error(SCALE_TARGET_ERROR, deployments, ("order-api",), "扩容预览")
        chosen = _resolved_preview_thread(
            message, snapshot, namespace, actor=actor, context_thread_id=context_thread_id,
            expected_targets=deployments, target_error=target_error,
            allow_pending_thread=allow_pending_thread, policy=active,
        )
        rule = active.rule_for(chosen["target"])
        if rule is None or not rule.min_replicas < desired <= rule.max_replicas:
            raise RouterMessageRejected(SCALE_COUNT_ERROR)
        return RouterActionPreview("scale", chosen["id"], replicas=desired, deployment=chosen["target"])

    if kind == "increase_memory_limit":
        deployments = active.deployments_for("increase_memory_limit")
        low_mib, high_mib = _memory_bounds(active, deployments)
        memory_mib = _parse_memory_mib(message, min_mib=low_mib, max_mib=high_mib)
        target_error = _target_error(MEMORY_TARGET_ERROR, deployments, ("order-api",), "内存调整预览")
        chosen = _resolved_preview_thread(
            message, snapshot, namespace, actor=actor, context_thread_id=context_thread_id,
            expected_targets=deployments, target_error=target_error,
            allow_pending_thread=allow_pending_thread, policy=active,
        )
        rule = active.rule_for(chosen["target"])
        if rule is None or not rule.min_memory_mib <= memory_mib <= rule.max_memory_mib:
            raise RouterMessageRejected(
                MEMORY_LIMIT_ERROR if (low_mib, high_mib) == (128, 2048)
                else f"内存上限预览需要明确指定 {rule.min_memory_mib} 至 {rule.max_memory_mib} MiB 之间的整数。"
            )
        return RouterActionPreview(
            "increase_memory_limit", chosen["id"], memory_mib=memory_mib, deployment=chosen["target"],
        )

    if kind == "rollback_image":
        deployments = active.deployments_for("rollback_image")
        target_error = _target_error(ROLLBACK_TARGET_ERROR, deployments, ("order-api",), "镜像回滚预览")
        chosen = _resolved_preview_thread(
            message, snapshot, namespace, actor=actor, context_thread_id=context_thread_id,
            expected_targets=deployments, target_error=target_error,
            allow_pending_thread=allow_pending_thread, policy=active,
        )
        return RouterActionPreview("rollback_image", chosen["id"], deployment=chosen["target"])

    deployments = active.deployments_for("recover_redis")
    target_error = _target_error(REDIS_TARGET_ERROR, deployments, ("redis-store",), "零副本恢复预览")
    chosen = _resolved_preview_thread(
        message, snapshot, namespace, actor=actor, context_thread_id=context_thread_id,
        expected_targets=deployments, target_error=target_error,
        allow_pending_thread=allow_pending_thread, policy=active,
    )
    return RouterActionPreview("recover_redis", chosen["id"], deployment=chosen["target"])


def plan_scale_preview(
    message: str, snapshot: dict, namespace: str, *, actor: str | None = None,
    context_thread_id: str | None = None,
    policy: ClusterPolicy | None = None,
) -> RouterScalePreview | None:
    preview = plan_action_preview(
        message, snapshot, namespace, actor=actor, context_thread_id=context_thread_id, policy=policy,
    )
    if preview is None:
        return None
    if preview.kind != "scale" or preview.replicas is None:
        raise RouterMessageRejected(PREVIEW_ERROR)
    return RouterScalePreview(preview.thread_id, preview.replicas)


def plan_message(
    message: str, snapshot: dict, namespace: str, *, actor: str | None = None,
    context_thread_id: str | None = None,
    policy: ClusterPolicy | None = None,
) -> list[RouterTask]:
    if _APPROVE.search(message):
        raise RouterMessageRejected(APPROVAL_ERROR)
    if _CHANGE.search(_CHANGE_HISTORY.sub("", message)):
        raise RouterMessageRejected(PREVIEW_ERROR)
    active = policy or load_policy()
    threads, aliases = _target_inventory(snapshot, namespace, active)
    session_ids = _session_ids(message)
    for thread in threads:
        if thread["target"] != namespace and (thread["id"] == context_thread_id or thread["id"].lower() in session_ids):
            aliases.setdefault(thread["target"].lower(), thread["target"])
            for alias, deployment in active.alias_map().items():
                if deployment == thread["target"]:
                    aliases.setdefault(alias, deployment)
    targets = _target_mentions(message, aliases)
    observations = _observations(message)
    has_reference = bool(_REFERENCE.search(message))
    scoped_context = bool(context_thread_id and not targets and observations)
    follow_up_intent = bool(session_ids or _FOLLOW_UP.match(message) or has_reference or scoped_context)
    if _has_unknown_resource(message, aliases, namespace):
        raise RouterMessageRejected(FOLLOW_UP_ERROR if follow_up_intent else UNKNOWN_TARGET_ERROR)
    namespace_request = namespace in {match[0].lower() for match in _RESOURCE.finditer(message)} or _NAMESPACE.search(message)
    comprehensive = bool(_COMPREHENSIVE.search(message))

    if follow_up_intent and (session_ids or targets or not namespace_request):
        thread = _context_thread(message, snapshot, threads, actor, context_thread_id, targets)
        if thread:
            if not (observations or _CHECK.search(message) or comprehensive):
                raise RouterMessageRejected(CLARIFY_ERROR)
            default_checks = _CORE_CHECKS if thread["target"] == namespace else _FULL_WORKLOAD_CHECKS
            chosen_checks = observations or (list(default_checks) if comprehensive else ["readiness"])
            if thread["target"] == namespace and any(kind in {"rollout", "endpoints"} for kind in chosen_checks):
                raise RouterMessageRejected(CLARIFY_ERROR)
            return [RouterTask(thread["target"], kind, thread["id"]) for kind in chosen_checks]
        has_target_threads = bool(targets and any(
            not item.get("parentThreadId") and item.get("target") == targets[0] and item.get("status") in _ACTIVE
            for item in threads
        ))
        if session_ids or has_reference or not targets or has_target_threads:
            raise RouterMessageRejected(FOLLOW_UP_ERROR)

    if not observations and not _CHECK.search(message) and not comprehensive and not namespace_request:
        raise RouterMessageRejected(CLARIFY_ERROR)
    if not targets:
        if not namespace_request or any(kind in {"rollout", "endpoints"} for kind in observations):
            raise RouterMessageRejected(CLARIFY_ERROR)
        default_ns = list(_CORE_CHECKS) if comprehensive else ["readiness"]
        return [RouterTask(namespace, kind) for kind in observations or default_ns]
    if len(targets) > 8:
        raise RouterMessageRejected(WORKLOAD_LIMIT_ERROR)

    default_for_target = (
        (_FULL_WORKLOAD_CHECKS if len(targets) == 1 else _CORE_CHECKS)
        if comprehensive else ("readiness",)
    )
    assigned = _observations_per_target(message, aliases, default_for_target)
    tasks = [RouterTask(target, kind) for target in targets
             for kind in dict.fromkeys(assigned.get(target) or list(default_for_target))]
    if len(tasks) > 8:
        raise RouterMessageRejected(TASK_LIMIT_ERROR)
    return tasks
