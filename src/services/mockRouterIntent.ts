import type { ConsoleSnapshot, DiagnosticTask, RemediationRequest, Thread } from '../types/domain';
import { ROUTER_FOLLOW_UP_ERROR, ROUTER_WORKLOAD_LIMIT_ERROR } from '../types/routerMessage';

export const routerNamespace = 'demo-app';
type Observation = DiagnosticTask['observation'];
const fullWorkloadChecks: readonly Observation[] = ['readiness', 'events', 'logs', 'rollout', 'endpoints', 'metrics'];
const coreChecks: readonly Observation[] = ['readiness', 'events', 'logs', 'metrics'];
const terms: Array<[Observation, RegExp]> = [
  ['logs', /日志|\blogs?\b/i], ['events', /事件|\bevents?\b/i],
  ['rollout', /发布(?:状态|进度|历史)|版本历史|回滚历史|\brollouts?\b|\b(?:release|rollback) history\b/i],
  ['endpoints', /端点|\bendpoints?\b/i],
  ['metrics', /指标|错误率|\b(?:metrics?|prometheus|cpu|qps)\b/i],
  ['readiness', /就绪|可用|健康|重启次数|\b(?:readiness|ready|health|restart counts?)\b/i],
];
const checkVerb = /检查|查看|读取|核对|排查|排障|诊断|看(?:一?下|看)|\b(?:check|inspect|read|show|diagnose)\b/i;
const comprehensiveCheck = /全面|综合|完整|彻底|全量|全方位|深入|全套|逐项|全部(?:信息|状态|指标|检查)?|(?:排查|诊断)(?:一下)?(?:根因|异常|故障|原因|问题)|怎么了|怎么回事|什么问题|为什么(?:异常|报错|崩溃|重启|失败|挂了?|不通)|\b(?:full|comprehensive|thorough|overall)\s+(?:check|inspect\w*|diagnos\w*|audit)|troubleshoot|root[- ]?cause\b/i;
const followUp = /^(?:(?:请你?|帮我|麻烦|please\b)\s*)*(?:继续|接着|跟进|补充|再(?:查|看)|(?:follow[ -]?up|continue)\b)/i;
const previous = /(?:刚才|上一个|上一轮|当前|这个|那个)(?:的|那(?:个|项|次))?\s*(?:服务|工作负载|事务|任务|诊断|检查|它)|(?:刚才|上一个|上一轮)\b|\b(?:same service|previous task|that incident)\b/i;
const session = /(?<![a-z0-9-])T-(?:[a-f\d]{32}|\d{1,10})(?![a-z0-9-])/gi;
const taskLimit = '一次最多可分派 8 项检查，请拆成两条消息。';
const targetPrompt = '还需要知道要检查哪个服务，以及你想查看什么。';
const unknownTarget = '没能定位要检查的工作负载，请确认名称。';
const changeHistory = /(?:扩容|缩容|回滚|重启|修复|变更)(?=次数|事件|历史|记录|日志)|\b(?:scale|rollback|restart|patch)(?=\s+(?:counts?|events?|history|records?|logs?)\b)/gi;
const changeIntent = /扩容|扩到|扩至|缩容|回滚|退回|重启|修复|拉起|(?:恢复|拉起|启动)(?:\s*[^，。；,.]{0,16})?(?:redis|副本)|(?:变更|调整|调到|调成|调高|修改|提高|提升|调大|扩大|增加|设为|设置|改成|改为)(?:\s*[^，。；,.]{0,20})?(?:副本|内存|镜像|配额|配置|上限|限额)|(?:副本|内存|镜像|配额|配置|上限|限额)(?:\s*[^，。；,.]{0,16})?(?:变更|调整|调到|调成|调高|修改|提高|提升|调大|扩大|增加|设为|设置|改成|改为)|扩展副本|\b(?:scale|rollback|revert|restart|remediate|recover|restore|apply|patch)\b/i;
const approvalVerb = /批准执行|审批通过|同意执行|立即执行|直接执行|\b(?:approve|apply)\b/i;
const prohibitChange = /(?:不要|禁止|无需|别)\s*(?:扩容|扩到|扩至|执行|回滚|调整|修改|提高|恢复|拉起)|\b(?:do not|don't|never)\s+(?:scale|apply|rollback|patch|recover|restore)\b/i;
const unsupportedChange = /缩容|重启(?!\s*redis)|\b(?:scale down|restart)\b/i;
const previewVerb = /预览|方案|提案|草案|准备|计划|生成|给出|dry[ -]?run|\bpreview\b|\bplan\b|\bproposal\b/i;
const noDiagnosis = new Set(['diagnosis_failed', 'observation_unavailable', 'verification_failed']);

function observations(text: string) {
  return terms.map(([kind, pattern]) => ({ kind, position: text.search(pattern) }))
    .filter(row => row.position >= 0).sort((a, b) => a.position - b.position).map(row => row.kind);
}

export function routerObservation(text: string) { return observations(text)[0]; }

type MockRouterPlan = { tasks: Array<DiagnosticTask & { parentId?: string }> } |
  { scale: { threadId: string; replicas: 2 | 3 } } |
  { remediation: { threadId: string; action: RemediationRequest } };

function parseMemoryMiB(message: string) {
  if (/\d+(?:\.\d+)?\s*(?:gi|mi|g|m)(?:b)?\s*(?:或|或者|到|至|~|～|[-/]|\bor\b)\s*\d+(?:\.\d+)?\s*(?:gi|mi|g|m)(?:b)?/i.test(message)) {
    return undefined;
  }
  const values = new Set<number>();
  for (const match of message.matchAll(/(?<![a-z0-9.-])(-?\d+(?:\.\d+)?)\s*(gi|mi|g|m)(?:b)?(?![a-z0-9])/gi)) {
    const amount = Number(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) return undefined;
    const mib = amount * (match[2].toLowerCase().startsWith('g') ? 1024 : 1);
    if (!Number.isInteger(mib)) return undefined;
    values.add(mib);
  }
  if (values.size !== 1) return undefined;
  const target = [...values][0];
  return target >= 128 && target <= 2048 ? target : undefined;
}

export function planMockMessage(message: string, snapshot: ConsoleSnapshot, contextThreadId?: string): MockRouterPlan {
  const threads = snapshot.threads.filter(thread => thread.namespace === routerNamespace);
  const workloads = new Map<string, string>();
  for (const pod of snapshot.pods.filter(pod => pod.namespace === routerNamespace)) {
    workloads.set(pod.deployment, pod.deployment);
    workloads.set(pod.name, pod.deployment);
  }
  for (const thread of threads) {
    if (thread.target !== routerNamespace) workloads.set(thread.target, thread.target);
  }
  if (workloads.has('redis-store')) workloads.set('redis', 'redis-store');
  if (workloads.has('order-api')) workloads.set('订单服务', 'order-api');
  const targets = (text: string) => [...new Set([
    ...(text.toLowerCase().match(/[a-z0-9][a-z0-9.-]*/g) ?? []).map(word => workloads.get(word.replace(/\.+$/, ''))),
    ...(text.includes('订单服务') ? [workloads.get('订单服务')] : []),
  ].filter((target): target is string => Boolean(target)))];
  const named = targets(message);
  const ids = [...new Set([...message.matchAll(session)].map(match => match[0].toLowerCase()))];
  const selected = threads.find(thread => thread.id === contextThreadId);
  const anchor = ids.length === 1 ? threads.find(thread => thread.id.toLowerCase() === ids[0]) : undefined;
  const requested = observations(message);
  const compatible = (thread: Thread) => named.length === 0 || (named.length === 1 && named[0] === thread.target);

  if (approvalVerb.test(message)) {
    throw new Error('请在对话中的审批卡片确认变更。');
  }

  const actionText = message.replace(changeHistory, '');
  if (changeIntent.test(actionText)) {
    if (prohibitChange.test(message) || unsupportedChange.test(actionText) || !previewVerb.test(message)) {
      throw new Error('要准备变更方案，请说明目标和变更内容。执行前需要在对话中审批。');
    }
    const kinds: Array<'scale' | 'increase_memory_limit' | 'rollback_image' | 'recover_redis'> = [];
    if (/内存|memory|\bram\b|\bmem\b/i.test(actionText)) kinds.push('increase_memory_limit');
    if ((/扩容|扩到|扩至|扩展副本|\bscale\b/i.test(actionText) && !kinds.includes('increase_memory_limit')) ||
        (/(?<![a-z0-9.-])(?:[0-9]+|一|二|两|三|四|五|六|七|八|九|十)\s*(?:个\s*)?(?:副本|replicas?\b)/i.test(message) && /扩容|扩到|扩至|\bscale\b/i.test(actionText))) {
      kinds.push('scale');
    }
    if (/回滚|退回|降级|\b(?:rollback|revert)\b/i.test(actionText)) kinds.push('rollback_image');
    if (/(?:恢复|拉起|重启|启动|recover|restore).{0,24}(?:redis|副本)|(?:redis).{0,24}(?:恢复|拉起|重启|启动|recover|restore)/i.test(actionText)) {
      kinds.push('recover_redis');
    }
    if (kinds.length !== 1) {
      throw new Error('要准备变更方案，请说明目标和变更内容。执行前需要在对话中审批。');
    }

    const kind = kinds[0];
    const resolveTarget = (expected: 'order-api' | 'redis-store', errorMsg: string) => {
      if (named.length > 1 || (named.length === 1 && named[0] !== expected)) throw new Error(errorMsg);
      const candidates = threads.filter(thread => thread.target === expected && thread.status === 'resolved' &&
        !thread.pendingApproval && !(thread.outcome && noDiagnosis.has(thread.outcome)));
      const source = ids.length ? anchor : selected && compatible(selected) ? selected : (candidates.length === 1 ? candidates[0] : candidates[0]);
      if (!source || !compatible(source) || !candidates.includes(source)) throw new Error(errorMsg);
      return source;
    };

    if (kind === 'scale') {
      const counts = new Set([...message.matchAll(/(?<![a-z0-9.-])([0-9]+|一|二|两|三|四|五|六|七|八|九|十)\s*(?:个\s*)?(?:副本|replicas?\b)/gi)]
        .map(match => ({ 二: '2', 两: '2', 三: '3' }[match[1]] ?? match[1])));
      const alt = /(?:[0-9]+|一|二|两|三|四|五|六|七|八|九|十)(?:\s*(?:个\s*)?(?:副本|replicas?))?\s*(?:或|或者|到|至|~|～|[-/]|\bor\b)\s*(?:[0-9]+|一|二|两|三|四|五|六|七|八|九|十)\s*(?:个\s*)?(?:副本|replicas?\b)/i;
      if (counts.size !== 1 || ![...counts].every(c => c === '2' || c === '3') || alt.test(message)) {
        throw new Error('扩容预览需要明确指定 2 或 3 个副本。');
      }
      const source = resolveTarget('order-api', '扩容预览目前支持 order-api，请先完成并定位该服务的诊断事务。');
      return { scale: { threadId: source.id, replicas: counts.has('3') ? 3 : 2 } };
    }
    if (kind === 'increase_memory_limit') {
      const memoryMiB = parseMemoryMiB(message);
      if (memoryMiB === undefined) throw new Error('内存上限预览需要明确指定 128 至 2048 MiB 之间的整数（如 768Mi 或 1Gi）。');
      const source = resolveTarget('order-api', '内存调整预览目前支持 order-api，请先完成并定位该服务的诊断事务。');
      return { remediation: { threadId: source.id, action: { kind, memoryMiB } } };
    }
    if (kind === 'rollback_image') {
      const source = resolveTarget('order-api', '镜像回滚预览目前支持 order-api，请先完成并定位该服务的诊断事务。');
      return { remediation: { threadId: source.id, action: { kind } } };
    }
    const source = resolveTarget('redis-store', 'Redis 恢复预览目前支持 redis-store，请先完成并定位该服务的诊断事务。');
    return { remediation: { threadId: source.id, action: { kind: 'recover_redis' } } };
  }

  const comprehensive = comprehensiveCheck.test(message);
  const hasPrevious = previous.test(message);
  const scoped = Boolean(selected && !named.length && requested.length > 0);
  if (ids.length || followUp.test(message) || hasPrevious || scoped) {
    const context = selected && compatible(selected) ? selected : undefined;
    const last = [...(snapshot.routerTimeline ?? [])].reverse().find(item => item.kind === 'message' && item.role === 'user' && item.threadIds?.length);
    const recent = last?.threadIds?.flatMap(id => threads.find(thread => thread.id === id) ?? []) ?? [];
    const recentScopes = new Set(recent.map(thread => thread.parentThreadId ?? thread.target));
    const recentThread = recentScopes.size === 1 ? recent.find(compatible) : undefined;
    const recentParent = threads.find(thread => thread.id === recentThread?.parentThreadId) ?? recentThread;
    const active = threads.filter(thread => thread.status !== 'resolved' && !thread.parentThreadId && compatible(thread));
    const source = ids.length ? anchor : context ?? (!named.length && hasPrevious ? recentParent : undefined) ??
      (!hasPrevious && active.length === 1 ? active[0] : undefined);
    if (source && named.length <= 1 && compatible(source)) {
      const fallback = source.target === routerNamespace ? coreChecks : fullWorkloadChecks;
      const chosen = requested.length ? requested : (comprehensive ? fallback : (['readiness'] as const));
      return { tasks: chosen.map(observation => ({ objective: message, target: source.target, parentId: source.id, observation })) };
    }
    const hasTargetThreads = Boolean(named.length === 1 && active.some(thread => thread.target === named[0]));
    if (ids.length || hasPrevious || !named.length || hasTargetThreads) throw new Error(ROUTER_FOLLOW_UP_ERROR);
  }

  if (!named.length) {
    if (!/orders-prod|production|demo-app|命名空间|集群|全局|总体|整体|\b(?:namespace|cluster)\b/i.test(message)) {
      if (/\b[a-z]+[a-z\d]*(?:-[a-z\d]+)+\b/i.test(message) && (requested.length || comprehensive)) throw new Error(unknownTarget);
      throw new Error(targetPrompt);
    }
    const base = comprehensive ? coreChecks : (['readiness'] as const);
    const checks = requested.length ? requested.filter(kind => kind !== 'rollout' && kind !== 'endpoints') : [...base];
    return { tasks: (checks.length ? checks : ['readiness'] as const).map(observation => ({
      objective: message, target: routerNamespace, observation,
    })) };
  }
  if (named.length > 8) throw new Error(ROUTER_WORKLOAD_LIMIT_ERROR);

  const defaultChecks: readonly Observation[] = comprehensive
    ? (named.length === 1 ? fullWorkloadChecks : coreChecks)
    : ['readiness'];
  const byTarget = new Map<string, Set<Observation>>();
  let bound: string[] = [];
  let pending: string[] = [];
  for (const clause of message.split(/[\n。；;，,！？!?]+|以及|和|并且|同时|\band\b|(?:并|再|接着)(?=检查|查看|读取|核对)/iu)) {
    const names = targets(clause);
    const checks = observations(clause);
    if (names.length && !checks.length) {
      pending.push(...names);
      if (checkVerb.test(clause)) {
        for (const t of pending) {
          const set = byTarget.get(t) ?? new Set<Observation>();
          for (const d of defaultChecks) set.add(d);
          byTarget.set(t, set);
        }
        pending = [];
      }
      continue;
    }
    if (!checks.length) {
      if (clause.trim()) bound = [];
      continue;
    }
    if (names.length || pending.length) {
      bound = [...new Set([...pending, ...names])];
      pending = [];
    }
    for (const target of bound) {
      const set = byTarget.get(target) ?? new Set<Observation>();
      for (const check of checks) set.add(check);
      byTarget.set(target, set);
    }
  }
  const tasks = named.flatMap(target => [...(byTarget.get(target) ?? defaultChecks)]
    .map(observation => ({ objective: message, target, observation })));
  if (tasks.length > 8) throw new Error(taskLimit);
  return { tasks };
}
