import type { AgentTeamMember, ConsoleAvailability, Thread, ThreadOutcome, ThreadStatus } from './domain';
import type { ToolObservation } from './tools';

const alertLabels = new Map([
  ['OOMKilled', '内存超限终止'],
  ['DemoPodOOMKilled', '内存超限终止'],
  ['HighCPU', 'CPU 使用率过高'],
  ['HighContainerCPU', '容器 CPU 使用率过高'],
  ['ConnRefused', '依赖连接被拒绝'],
  ['DemoOrderRedisUnavailable', 'Redis 依赖不可用'],
  ['DemoOrderApiHighTraffic', '请求量异常升高'],
  ['KubePodCrashLooping', 'Pod 反复崩溃'],
  ['KubeNodeMemoryPressure', '节点内存压力'],
]);

export const DISPLAY_NAMESPACE = 'orders-prod';

export function displayNamespace(namespace?: string) {
  return !namespace || namespace === 'demo-app' ? DISPLAY_NAMESPACE : namespace;
}

const sessionId = /(?<![a-z0-9-])T-(?:[a-f\d]{32}|\d{1,10})(?![a-z0-9-])/i;
const internalId = /\b(?:T-(?:[a-f\d]{32}|\d{1,10})|(?:proposal|spill|message|step|audit)-[a-f\d]{32})\b/gi;
const internalAgentName = /\b(?:norma[-\s]+worker|(?:norma|observer)-[a-f\d]{6,32}|worker-(?:\d+|drill))\b/gi;
const internalNamespace = /\bdemo-app\b/gi;
const smokePrefix = /\b(?:PodPondLocalInstalled|PodPondOfficialFlash|PodPondReplan|PodPondDesktopPrivateK3s|ValidationAlertLifecycle|PodPondPrivateGatewayValidation|PodPondValidationMemoryPressure)-?[a-f\d]{6,32}\b/i;
const generatedPod = /\b(?:Pod\s+)?([a-z][a-z\d-]*?)-[a-f\d]{7,10}-[a-z\d]{5}\b/g;

export function sessionLookupIntent(text: string) {
  const ids = [...text.matchAll(new RegExp(sessionId.source, 'gi'))];
  if (ids.length !== 1) return undefined;
  const id = 'T-' + ids[0][0].slice(2).toLowerCase();
  if (text.trim().toLowerCase() === id.toLowerCase()) return id;
  const followUp = /继续\s*(?:检查|排查|诊断|查看|分析|执行|观察)|跟进|追加|补充|重新(?:检查|排查|诊断)|再(?:检查|排查|诊断)|^\s*(?:请\s*)?(?:检查|排查|诊断|执行|分析)|\b(?:follow[ -]?up|continue|recheck|investigate|diagnose)\b/i;
  const lookup = /回看|回顾|查看|查找|打开|复盘|总结|发生了什么|历史|\b(?:history|review|recall|find|show|open|summari[sz]e)\b/i;
  return lookup.test(text) && !followUp.test(text) ? id : undefined;
}

export function hideSessionIds(text: string) {
  return text.replace(new RegExp(sessionId.source, 'gi'), '该会话');
}

export function sanitizeDisplayText(text: string) {
  return hideSessionIds(text).replace(internalNamespace, DISPLAY_NAMESPACE);
}

function observationTitle(text: string) {
  if (/rollout|发布|版本历史/i.test(text)) return '核对发布与版本';
  if (/endpoint|端点/i.test(text)) return '检查服务端点';
  if (/metrics|metric|Prometheus|指标/i.test(text)) return '检查工作负载指标';
  if (/readiness|ready|就绪/i.test(text)) return '检查服务就绪状态';
  if (/memory pressure|内存压力/i.test(text)) return '检查内存压力';
  if (/\blogs?\b|日志/i.test(text)) return '检查容器日志';
  if (/\bevents?\b|事件/i.test(text)) return '检查集群事件';
  return undefined;
}

export function userFacingText(text: string, fallback?: string) {
  const smoke = smokePrefix.test(text);
  if (smoke && !/\p{Script=Han}/u.test(text)) return observationTitle(text) ?? '运行环境验收';
  const safe = text.replace(new RegExp(smokePrefix.source, 'gi'), '运行环境验收').replace(generatedPod, '$1 实例')
    .replace(internalAgentName, '诊断助手')
    .replace(internalNamespace, DISPLAY_NAMESPACE)
    .replace(internalId, value => /^T-/i.test(value) ? '该会话' : '关联记录');
  if (fallback && !/\p{Script=Han}/u.test(safe) && safe.trim().split(/\s+/).length > 9) {
    return observationTitle(safe) ?? fallback;
  }
  return safe;
}

export function podDisplayName(pod: { name: string; deployment?: string }, siblings: readonly { name: string; deployment?: string }[] = []) {
  const service = pod.deployment && pod.deployment !== pod.name ? pod.deployment : undefined;
  const compact = userFacingText(pod.name);
  if (!service && compact === pod.name) return pod.name;
  const name = service ?? compact.replace(/ 实例$/, '');
  const peers = [...new Set(siblings.filter(item => item.deployment === pod.deployment).map(item => item.name))].sort();
  const position = peers.indexOf(pod.name);
  return name + ' 实例' + (peers.length > 1 && position >= 0 ? ` ${position + 1}` : '');
}

export function incidentTitle(thread: Thread) {
  if (thread.routerTurnThreadId && thread.diagnostic) {
    return `检查${observationLabels[thread.diagnostic.observation]}`;
  }
  const alert = thread.alertName.trim();
  const intent = alert || thread.objective?.trim() || '';
  const label = alertLabels.get(alert) ?? userFacingText(intent).replace(/^(?:Pod\s+)?([a-z][a-z\d-]+) 实例\s*[:：]?[\s.-]*/i, '');
  if (label && !/\p{Script=Han}/u.test(label) && !alertLabels.has(alert)) {
    return observationTitle(label) ?? (thread.objective === alert || thread.diagnostic ? '工作负载诊断' : '工作负载告警');
  }
  return label ? (label.length > 36 ? label.slice(0, 35).trimEnd() + '…' : label) : '工作负载诊断';
}

export function incidentResource(thread: Thread) {
  const ns = displayNamespace(thread.namespace);
  return thread.target === thread.namespace ? ns : `${ns}/${userFacingText(thread.target)}`;
}

const fullTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

export function displayTimestamp(value: string) {
  const date = /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : null;
  if (date && Number.isFinite(date.valueOf())) return fullTime.format(date);
  return /^\d\d:\d\d:\d\d/.test(value) ? value.slice(0, 8) : value;
}

export function incidentOption(thread: Thread) {
  return `${userFacingText(thread.target)} · ${incidentTitle(thread)} · ${displayTimestamp(thread.createdAt)}`;
}

export function incidentSearchText(thread: Thread, worker?: string) {
  return [incidentTitle(thread), thread.alertName, incidentResource(thread), thread.objective,
    thread.id, thread.workerId, worker].join(' ').toLowerCase();
}

export function hasAssignedWorker(thread: Thread) {
  return Boolean(thread.workerId) && !(thread.status === 'queued' && thread.workerId === 'Observer-' + thread.id.slice(-6));
}

export function createWorkerNames(threads: readonly Thread[], workerIds: readonly string[] = []) {
  const ids = new Set([...threads.filter(hasAssignedWorker).map(thread => thread.workerId), ...workerIds].filter(Boolean));
  return new Map([...ids].map(id => [id, '诊断助手']));
}

export function workerName(id: string, names: ReadonlyMap<string, string>) {
  return names.get(id) ?? '诊断助手';
}

const agentRoleLabels: Record<AgentTeamMember['role'], string> = {
  lead: '事务协调',
  diagnostician: '现象诊断',
  recovery_reviewer: '恢复方案复核',
};

export function agentDisplayName(role: AgentTeamMember['role']) {
  return agentRoleLabels[role] ?? '子智能体';
}

export const observationLabels: Record<ToolObservation, string> = {
  readiness: '服务就绪状态', events: '集群事件', logs: '容器日志',
  rollout: '发布状态', endpoints: '服务端点', metrics: '指标趋势',
};

export function assignedWorkerName(thread: Thread, names: ReadonlyMap<string, string>) {
  return hasAssignedWorker(thread) ? workerName(thread.workerId, names) : '等待诊断助手';
}

const activeStates: ThreadStatus[] = ['pending_approval', 'running', 'queued'];

export type ThreadDisplayStatus = ThreadStatus | ThreadOutcome | 'retrying' | 'waiting_for_relay' | 'waiting_for_cluster' | 'verifying';

export const threadStatusPresentation = {
  queued: { label: '排队中', tone: 'info' },
  running: { label: '执行中', tone: 'info' },
  pending_approval: { label: '待审批', tone: 'pending' },
  resolved: { label: '已完成', tone: 'resolved' },
  diagnosis_failed: { label: '诊断失败', tone: 'error' },
  observation_unavailable: { label: '观测未完成', tone: 'warning' },
  health_verified: { label: '健康复查通过', tone: 'healthy' },
  verification_failed: { label: '修复未完成', tone: 'error' },
  cancelled: { label: '已取消', tone: 'warning' },
  retrying: { label: '等待自动重试', tone: 'warning' },
  waiting_for_relay: { label: '等待模型中继', tone: 'warning' },
  waiting_for_cluster: { label: '等待集群连接', tone: 'warning' },
  verifying: { label: '执行与复查中', tone: 'info' },
} as const satisfies Record<ThreadDisplayStatus, { label: string; tone: string }>;

export function getThreadStatusPresentation(status: string): { label: string; tone: 'critical' | 'warning' | 'healthy' | 'info' | 'pending' | 'error' | 'resolved' } {
  if (Object.prototype.hasOwnProperty.call(threadStatusPresentation, status)) {
    return threadStatusPresentation[status as ThreadDisplayStatus];
  }
  return { label: '已记录', tone: 'info' };
}

export function threadDisplayStatus(thread: Thread, availability?: ConsoleAvailability): ThreadDisplayStatus {
  if (thread.status === 'queued') {
    if (thread.retryAt) return 'retrying';
    if (availability?.cluster === 'unavailable' || availability?.cluster === 'disabled') return 'waiting_for_cluster';
    if (availability?.modelRelay === 'offline') return 'waiting_for_relay';
  } else if (thread.status === 'running' && thread.taskState === 'verifying') {
    return 'verifying';
  } else if (thread.status === 'resolved') {
    if (thread.outcome && Object.prototype.hasOwnProperty.call(threadStatusPresentation, thread.outcome)) {
      return thread.outcome;
    }
    if (thread.postMortem?.startsWith('## 诊断中止')) return 'diagnosis_failed';
    const verification = [...thread.steps].reverse().find(step => step.toolCall?.name === 'verify_cluster_health')?.toolCall?.output;
    if (verification?.healthy === true || verification?.ready === true) return 'health_verified';
    if (verification?.healthy === false || verification?.ready === false) return 'verification_failed';
    if (thread.postMortem?.includes('- 结果：K3s 观测未取得数据。')) return 'observation_unavailable';
  }
  return Object.prototype.hasOwnProperty.call(threadStatusPresentation, thread.status) ? thread.status : 'resolved';
}

export function threadNeedsAttention(status: ThreadDisplayStatus) {
  return status === 'diagnosis_failed' || status === 'observation_unavailable' || status === 'verification_failed';
}

export function groupDisplayStatus(status: ThreadStatus, tasks: readonly Thread[], availability?: ConsoleAvailability): ThreadDisplayStatus {
  const states = tasks.filter(task => task.status === status).map(task => threadDisplayStatus(task, availability));
  if (status === 'resolved') {
    return states.find(threadNeedsAttention) ?? (states.includes('health_verified') ? 'health_verified' : status);
  }
  return states.includes(status) ? status : states[0] ?? status;
}

export function groupIncidents(threads: readonly Thread[]) {
  const ids = new Set(threads.map(thread => thread.id));
  const roots: Thread[] = [];
  const children = new Map<string, Thread[]>();
  for (const thread of threads) {
    const parent = thread.parentThreadId;
    if (!parent || !ids.has(parent)) {
      roots.push(thread);
      continue;
    }
    const group = children.get(parent);
    if (group) group.push(thread);
    else children.set(parent, [thread]);
  }
  return roots.map(root => {
    const tasks = [root];
    const seen = new Set([root.id]);
    for (const task of tasks) {
      for (const child of children.get(task.id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        tasks.push(child);
      }
    }
    const status = activeStates.find(state => tasks.some(task => task.status === state)) ?? 'resolved';
    return { root, tasks, status };
  });
}
