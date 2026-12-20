import type { ApprovalDiff, AuditLog, AuthorizationPolicy, AutoReviewStatus, ChaosScenarioId, ConsoleSnapshot, DiagnosticTask, K8sEvent, PodStatus, RemediationRequest, RouterAttachment, RouterAttachmentSummary, RouterTaskSubmission, RouterTimelineItem, SpillLogLine, ThinkingLevel, Thread, TraceStep } from '../types/domain';
import type { ActionAccepted, ConsoleStreamEvent, StreamOptions } from '../types/stream';
import { ROUTER_MESSAGE_LIMIT } from '../types/routerMessage';
import { observationLabels } from '../types/presentation';
import { consoleReducer, createInitialState } from '../state/consoleReducer';
import { initialSnapshot } from './mockData';
import { memoryMi, memoryPatch, redisRestore, replan, rollback, scalePreview } from './mockProposals';
import { readMockSpill } from './mockSpill';
import { planMockMessage, routerNamespace, routerObservation } from './mockRouterIntent';

type EventType = ConsoleStreamEvent['type'];
type Payload<K extends EventType> = Extract<ConsoleStreamEvent, { type: K }>['payload'];
type Subscriber = { options: StreamOptions; callback: (event: ConsoleStreamEvent) => void };
const clock = () => new Date().toLocaleTimeString('en-GB');
const stamp = () => new Date().toLocaleTimeString('en-GB', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
});
const id = () => crypto.randomUUID();
const stableImage = 'registry.local/order-api:v1.0-stable';
const leakingImage = 'registry.local/order-api:v2.1-leak';
type RouterApproval = Extract<RouterTimelineItem, { kind: 'approval' }>;

function routerApproval(thread: Thread, proposal: ApprovalDiff, timestamp: string): RouterApproval {
  return { id: 'approval:' + proposal.id, kind: 'approval', threadId: thread.id, workerId: thread.workerId,
    proposal, status: 'pending', timestamp };
}

function step(role: string, roleType: TraceStep['roleType'], thinking: string, toolCall?: TraceStep['toolCall'], latencyMs = 0, tokens = 0): TraceStep {
  return { id: id(), role, roleType, timestamp: stamp(), thinking, toolCall, latencyMs, tokens };
}

function threadOf(event: ConsoleStreamEvent): string | undefined {
  if (event.type === 'thread.updated') return event.payload.id;
  if (event.type === 'audit.appended') return event.payload.thread;
  if ('threadId' in event.payload) return event.payload.threadId;
}

function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
    function cancel() { clearTimeout(timer); reject(new DOMException('场景已取消', 'AbortError')); }
    signal.addEventListener('abort', cancel, { once: true });
  });
}

// All views, including future snapshots, are projections of the same event sequence.
export class MockSseEngine {
  private state = createInitialState(structuredClone(initialSnapshot));
  private subscribers = new Set<Subscriber>();
  private history: ConsoleStreamEvent[] = [];
  private serial = 0;
  private threadNumber = 104;
  private lifecycle = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private tick = 0;
  private routes = new Map<ChaosScenarioId, string>();
  private pendingChecks = new Map<string, { diagnosis: string; action: string }>();
  private autoReviewTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private drilling = false;

  constructor(private readonly stepDelayMs = 650) {
    for (const pod of this.snapshot.pods) {
      if (pod.deployment === 'order-api') pod.replicaSet = pod.image.includes('leak') ? 'order-api-canary' : 'order-api-stable';
    }
    for (const thread of this.snapshot.threads) {
      const seed = thread.id === 'T-104' ? ['order-api-7f8b9c-x9k2p'] : ['order-api-5c2a1d-m4q8r'];
      if (thread.alertName === 'ConnRefused') seed.push('redis-store-9a1f4c-k8w2n');
      thread.resourceRefs = seed;
    }
    this.snapshot.cursor = '0';
    this.snapshot.routerTimeline = [...this.snapshot.threads].reverse().flatMap<RouterTimelineItem>(thread => [
      { id: 'dispatch:' + thread.id, kind: 'dispatch', timestamp: thread.createdAt, threadId: thread.id, workerId: thread.workerId, reused: false,
        text: '已归并 ' + thread.alertName + ' 告警，委派 ' + thread.namespace + '/' + thread.target + ' 诊断。' },
      thread.pendingApproval ? routerApproval(thread, thread.pendingApproval, thread.steps.at(-1)?.timestamp ?? thread.createdAt) :
        { id: 'resolution:' + thread.id, kind: 'message', role: 'router', timestamp: thread.steps.at(-1)?.timestamp ?? thread.createdAt, threadId: thread.id,
          text: '健康复查通过。' + (thread.target === 'redis-store' ? 'Redis 端点已恢复，上游错误率归零。' : '稳定副本已扩至 3，CPU 回落至 29%。') },
    ]);
    this.snapshot.podLogs = Object.fromEntries(this.snapshot.pods.map(pod => [pod.name, [this.podLine(pod, 1)]]));
    for (const event of this.snapshot.events) {
      event.threadId = event.reason === 'ScalingReplicaSet' ? 'T-103' : event.object.includes('redis-store') ? 'T-102' : 'T-104';
    }
  }

  private get snapshot(): ConsoleSnapshot { return this.state.snapshot; }
  getSnapshot() { return structuredClone(this.snapshot); }
  getThread(threadId: string) { return structuredClone(this.snapshot.threads.find(t => t.id === threadId)); }

  getPodLogs(name: string, previous = false): { lines: SpillLogLine[]; previous?: boolean; previousUnavailable?: boolean; unavailable?: string } {
    if (!previous) return { lines: structuredClone(this.snapshot.podLogs?.[name] ?? []) };
    const pod = this.snapshot.pods.find(item => item.name === name);
    if (!pod || (pod.restarts === 0 && pod.status === 'Running')) {
      return { lines: [], previous: true, previousUnavailable: true, unavailable: 'previous_not_found' };
    }
    const baseLines = this.snapshot.podLogs?.[name] ?? [];
    const crashLine: SpillLogLine = {
      number: (baseLines.at(-1)?.number ?? 0) + 1,
      timestamp: clock(),
      level: 'FATAL',
      text: pod.status === 'OOMKilled'
        ? 'Previous container terminated: Exit Code 137 (OOMKilled · Heap limit reached)'
        : `Previous container terminated (${pod.status}, restarts=${pod.restarts})`,
      highlight: true,
    };
    return { lines: [...structuredClone(baseLines), crashLine], previous: true, previousUnavailable: false };
  }

  cancelThread(threadId: string): { cancelled: boolean; threadId: string } {
    const thread = this.thread(threadId);
    if (thread.status !== 'queued') throw new Error('只有排队等待中的任务可以取消。');
    this.change(threadId, {
      status: 'resolved',
      outcome: 'cancelled',
      retryAt: null,
      routingMode: '值班人员已取消排队',
      postMortem: `## 诊断已取消（${threadId}）\n\n值班人员在队列等待期间取消了本次诊断任务。`,
    });
    this.audit(threadId, 'sre-admin', 'cancel_thread', thread.target, 'READ_ONLY', 'CANCELLED', 'Cancelled queued diagnostic thread');
    this.routerMessage('router', `已取消排队任务 ${thread.target}。`, threadId);
    return { cancelled: true, threadId };
  }

  subscribe(options: StreamOptions, callback: Subscriber['callback']) {
    const subscriber = { options, callback };
    if (options.afterId !== undefined) {
      const firstAvailable = Number(this.history[0]?.id ?? 1);
      const cursor = Number(options.afterId);
      if (!Number.isSafeInteger(cursor) || cursor < firstAvailable - 1 || cursor > this.serial) {
        throw new Error('事件游标已过期，请重新读取快照。');
      }
      for (const event of this.history) {
        if (Number(event.id) > Number(options.afterId)) this.deliver(subscriber, event);
      }
    }
    this.subscribers.add(subscriber);
    if (!this.timer) this.timer = setInterval(() => this.sampleTelemetry(), 2000);
    options.onStatus?.('connected');
    return () => {
      this.subscribers.delete(subscriber);
      if (!this.subscribers.size) { clearInterval(this.timer); this.timer = undefined; }
    };
  }

  private deliver({ options, callback }: Subscriber, event: ConsoleStreamEvent) {
    const target = threadOf(event);
    if (!options.threadId) { callback(event); return; }
    if (target) { if (target === options.threadId) callback(event); return; }
    const thread = this.snapshot.threads.find(item => item.id === options.threadId);
    if (!thread) return;
    const refs = thread.resourceRefs ?? [];
    if (event.type === 'pod.updated') callback({ ...event, payload: event.payload.filter(p => refs.includes(p.name)) });
    if (event.type === 'pod.log' && refs.includes(event.payload.podName)) callback(event);
    if (event.type === 'watchdog.updated' && event.payload.worker === thread.workerId) callback(event);
  }

  private emit<K extends EventType>(type: K, payload: Payload<K>) {
    const event = { id: String(++this.serial), timestamp: new Date().toISOString(), type, payload } as ConsoleStreamEvent;
    this.state = consoleReducer(this.state, { type: 'stream.event', event });
    this.history.push(event);
    if (this.history.length > 2048) this.history.shift();
    for (const subscriber of this.subscribers) this.deliver(subscriber, event);
  }

  async getSpillLog(refId: string, cursor?: string) {
    await this.wait();
    const [template, threadId] = refId.split(':');
    const thread = threadId ? this.thread(threadId) : undefined;
    if (threadId && !thread?.steps.some(s => s.inlineSpill?.refId === refId)) return undefined;
    const pod = thread?.resourceRefs?.find(ref => ref.startsWith('order-api'));
    return readMockSpill(threadId ? template + ':' + threadId : refId, cursor, pod);
  }

  private thread(threadId: string) {
    const thread = this.snapshot.threads.find(t => t.id === threadId);
    if (!thread) throw new Error('找不到对应 Thread');
    return thread;
  }
  private wait() { return pause(this.stepDelayMs, this.lifecycle.signal); }
  private change(threadId: string, change: Partial<Thread>) {
    this.emit('thread.updated', { ...this.thread(threadId), ...change });
  }
  private routerMessage(role: 'router' | 'user', text: string, threadId?: string, threadIds?: string[],
    meta?: { thinkingLevel?: ThinkingLevel; model?: string; attachments?: RouterAttachmentSummary[] }) {
    this.emit('router.item', {
      id: id(), kind: 'message', role, text, threadId, threadIds, timestamp: stamp(),
      ...(meta?.thinkingLevel && role === 'user' ? { thinkingLevel: meta.thinkingLevel } : {}),
      ...(meta?.model && role === 'user' ? { model: meta.model } : {}),
      ...(meta?.attachments?.length && role === 'user' ? { attachments: meta.attachments } : {}),
    });
  }
  private routerDispatch(thread: Thread, text: string) {
    this.emit('router.item', { id: 'dispatch:' + thread.id, kind: 'dispatch', threadId: thread.id,
      workerId: thread.workerId, reused: Boolean(thread.workerReused), text, timestamp: stamp() });
  }
  private recordApproval(thread: Thread, proposal: ApprovalDiff, status: RouterApproval['status'], instruction?: string) {
    const item = routerApproval(thread, proposal, stamp());
    const previous = this.snapshot.routerTimeline?.find(row => row.id === item.id);
    this.emit('router.item', { ...item, timestamp: previous?.timestamp ?? item.timestamp, status, instruction });
  }
  private workerAssignment(threadId: string, matches: (thread: Thread) => boolean) {
    const activeWorkers = new Set(this.snapshot.threads.filter(t => t.status !== 'resolved').map(t => t.workerId));
    const candidate = this.snapshot.threads.find(t => t.status === 'resolved' && matches(t) && !activeWorkers.has(t.workerId));
    return { workerId: candidate?.workerId ?? 'Worker-' + String(Number(threadId.slice(2)) - 100).padStart(2, '0'),
      workerReused: Boolean(candidate) };
  }
  private add(threadId: string, item: TraceStep) {
    this.emit('trace.step', { threadId, step: item });
  }
  private async streamSummary(threadId: string, item: TraceStep) {
    const chunks = item.thinking?.match(/.{1,12}/gu) ?? [];
    this.add(threadId, { ...item, thinking: chunks.shift() ?? '' });
    for (const text of chunks) {
      await pause(Math.min(70, this.stepDelayMs), this.lifecycle.signal);
      this.emit('trace.delta', { threadId, stepId: item.id, text });
    }
  }
  private event(threadId: string, type: K8sEvent['type'], reason: string, object: string, message: string) {
    this.emit('k8s.event', { id: id(), time: clock(), type, threadId, reason, object, message });
  }
  private audit(threadId: string, actor: string, tool: string, target: string, risk: string, decision: string, detail: string) {
    const log: AuditLog = { id: id(), time: clock(), actor, thread: threadId, tool, target: 'demo-app/' + target, risk, decision, detail };
    this.emit('audit.appended', log);
  }
  private watchdog(worker: string, status: string, loops: string, action: string) {
    this.emit('watchdog.updated', { id: id(), time: clock(), worker, heartbeat: status === 'SUSPENDED_HITL' ? '暂停' : '0s', status, loops, action });
  }
  private sample(threadId: string, cpuPercent: number, memoryUsage: number, errorPercent: number) {
    this.emit('metrics.sample', { threadId, sample: { timestamp: Date.now(), cpuPercent, memoryMi: memoryUsage, errorPercent } });
  }

  private podLine(pod: PodStatus, number: number): SpillLogLine {
    if (pod.status === 'OOMKilled' || pod.status === 'CrashLoopBackOff') return { number, timestamp: stamp(), level: 'ERROR', text: 'previous container · Exit 137 (OOMKilled) · restart backoff' };
    if (pod.ready !== '1/1') return { number, timestamp: stamp(), level: 'WARN', text: pod.status + ' · endpoint unavailable' };
    if (pod.deployment === 'order-api' && this.snapshot.pods.some(p => p.deployment === 'redis-store' && p.ready !== '1/1')) {
      return { number, timestamp: stamp(), level: 'ERROR', text: 'GET /orders · HTTP 500 · redis-store:6379 ConnectionRefused' };
    }
    const entries = pod.deployment === 'redis-store' ? ['PING → PONG', 'INFO clients · connected_clients=12'] : ['GET /healthz 200 OK', 'GET /readyz 200 OK', 'GET /metrics 200 OK'];
    return { number, timestamp: stamp(), level: 'INFO', text: entries[number % entries.length] };
  }

  private updatePods(pods: PodStatus[]) {
    this.emit('pod.updated', pods);
    this.appendPodLogs();
    for (const [threadId, check] of this.pendingChecks) {
      if (this.health(threadId).healthy) this.finish(threadId, check.diagnosis, check.action);
    }
  }

  private appendPodLogs() {
    for (const pod of this.snapshot.pods) {
      const seq = (this.snapshot.podLogs?.[pod.name]?.at(-1)?.number ?? 0) + 1;
      this.emit('pod.log', { podName: pod.name, line: this.podLine(pod, seq) });
    }
  }

  private sampleTelemetry() {
    this.tick++;
    const worker = this.snapshot.threads.find(t => t.status === 'running');
    this.watchdog(worker?.workerId ?? 'Watchdog', 'HEALTHY', '0/3', worker ? 'Worker 心跳正常，执行状态已保存。' : '巡检完成，待审批任务暂停超时计时。');
    this.appendPodLogs();
    for (const thread of this.snapshot.threads.filter(t => t.status !== 'resolved' && !t.diagnostic)) {
      const drift = (this.tick % 5) - 2;
      const profile = thread.metricsProfile;
      this.sample(thread.id, Math.max(0, Math.min(100, (profile.cpuSeries.at(-1) ?? 20) + drift)),
        Math.max(0, Math.min(profile.limitMi, (profile.memorySeries.at(-1) ?? 128) + drift)),
        profile.errorSeries.at(-1) ?? 0);
    }
  }

  createDiagnosticTask(parentId: string, task: DiagnosticTask): { threadId: string } {
    const parent = this.thread(parentId);
    const objective = task.objective?.trim();
    if (!objective || objective.length > 240) throw new Error('请输入 1 至 240 字的诊断目标。');
    if (!['readiness', 'events', 'logs', 'rollout', 'endpoints', 'metrics'].includes(task.observation)) throw new Error('请选择只读检查方式。');
    const relatedPods = this.snapshot.pods.filter(p => p.namespace === parent.namespace && p.deployment === task.target);
    if (parent.namespace !== 'demo-app' || !relatedPods.length) throw new Error('请选择 demo-app 中现有的工作负载。');
    const threadId = 'T-' + (++this.threadNumber);
    const workerId = 'Worker-' + String(this.threadNumber - 100).padStart(2, '0');
    const child: Thread = {
      id: threadId, parentThreadId: parent.id, diagnostic: { ...task, objective }, target: task.target,
      resourceRefs: relatedPods.map(p => p.name), namespace: parent.namespace, alertName: objective, severity: 'info',
      status: 'running', workerId, routingMode: '只读子任务', createdAt: clock(), durationMs: 0, totalTokens: 0,
      metricsProfile: { memorySeries: [], cpuSeries: [], errorSeries: [], labels: [], limitMi: 0 },
      pendingApproval: null, postMortem: null, steps: [],
    };
    this.emit('thread.updated', child);
    this.routerDispatch(child, '委派 ' + parent.id + ' 的只读子任务：' + objective);
    this.audit(child.id, 'SRE', 'create_diagnostic_task', task.target, 'READ_ONLY', 'DISPATCHED', parent.id + ' → ' + child.id + ' · ' + objective);
    this.add(child.id, step('Router', 'router', '按人工目标分配独立的只读 Worker。', {
      name: 'dispatch_worker_thread', args: { parent_thread_id: parent.id, objective, target: task.target },
      output: { thread_id: child.id, worker_id: workerId, access: 'read_only' },
    }));
    this.background(this.observeDiagnostic(child, task));
    return { threadId };
  }

  submitRouterTasks(input: RouterTaskSubmission): { threadIds: string[] } {
    if (input.message !== undefined) {
      return this.routeMessage(input.message, input.contextThreadId, input.thinkingLevel, input.model, input.attachments);
    }

    const objectives = input.objectives.map(text => text.trim()).filter(Boolean);
    if (!objectives.length || objectives.length > 8 || objectives.some(text => text.length > 240)) {
      throw new Error('请提交 1 至 8 项事务，每项不超过 240 字。');
    }
    if (input.threadId) {
      const thread = this.thread(input.threadId);
      for (const objective of objectives) {
        this.routerMessage('user', objective, thread.id);
        this.add(thread.id, step('SRE Engineer', 'human', objective));
      }
      this.routerMessage('router', thread.status === 'resolved' ? '补充说明已归档。' : '已将补充说明加入此事务的上下文。', thread.id);
      return { threadIds: [thread.id] };
    }

    return { threadIds: objectives.map(objective => {
      const lowered = objective.toLowerCase();
      const explicit = this.snapshot.pods.find(pod =>
        pod.namespace === routerNamespace && (lowered.includes(pod.deployment) || lowered.includes(pod.name)))?.deployment;
      const target = explicit ?? (/redis/i.test(objective) ? 'redis-store' :
        /oom|order.?api|订单|内存|流量|cpu/i.test(objective) ? 'order-api' : routerNamespace);
      return this.dispatchRouterTask({ objective, target, observation: routerObservation(objective) ?? 'readiness' }, objective);
    }) };
  }

  private routeMessage(input: string, contextThreadId?: string, thinkingLevel?: ThinkingLevel,
    model?: string, attachments?: RouterAttachment[]): { threadIds: string[] } {
    const message = input.trim();
    if (!message || input.length > ROUTER_MESSAGE_LIMIT || input.includes('\0')) {
      throw new Error(`请输入 1 至 ${ROUTER_MESSAGE_LIMIT} 字的消息。`);
    }
    const attachmentSummaries: RouterAttachmentSummary[] | undefined = attachments?.length
      ? attachments.slice(0, 4).map(att => ({
          name: att.name,
          kind: att.kind,
          size: att.size,
          ...(att.mimeType ? { mimeType: att.mimeType } : {}),
          ...(att.content ? { preview: att.content.slice(0, 240) } : {}),
        }))
      : undefined;
    const plan = planMockMessage(message, this.snapshot, contextThreadId);
    if ('scale' in plan) {
      const { threadId, replicas } = plan.scale;
      this.proposeScale(threadId, replicas, message);
      return { threadIds: [threadId] };
    }
    if ('remediation' in plan) {
      const { threadId, action } = plan.remediation;
      this.proposeRemediation(threadId, action, message);
      return { threadIds: [threadId] };
    }
    const threadIds = plan.tasks.map(() => 'T-' + (++this.threadNumber));
    this.routerMessage('user', message, threadIds[0], threadIds, {
      thinkingLevel,
      model,
      attachments: attachmentSummaries,
    });
    plan.tasks.forEach((task, index) => {
      const { parentId, ...diagnostic } = task;
      this.dispatchRouterTask(diagnostic, undefined, parentId, {
        threadId: threadIds[index],
        anchor: threadIds[0],
        thinkingLevel,
        model,
        attachments: attachmentSummaries,
      });
    });
    return { threadIds };
  }

  proposeScale(threadId: string, replicas: 2 | 3, message?: string): { proposalId: string } {
    const thread = this.thread(threadId);
    const current = this.snapshot.pods.filter(pod => pod.replicaSet === 'order-api-stable').length;
    if (thread.target !== 'order-api' || thread.status !== 'resolved' || thread.pendingApproval ||
      current < 1 || current >= replicas) {
      throw new Error('当前事务无法生成扩容预览，请检查已有审批和副本状态。');
    }
    const proposal = scalePreview(id(), current, replicas);
    if (message) this.routerMessage('user', message, threadId);
    this.requireApproval(threadId, proposal);
    return { proposalId: proposal.id };
  }

  proposeRemediation(threadId: string, action: RemediationRequest, message?: string): { proposalId: string } {
    const thread = this.thread(threadId);
    const expectedTarget = action.kind === 'recover_redis' ? 'redis-store' : 'order-api';
    if (thread.target !== expectedTarget || thread.status !== 'resolved' || thread.pendingApproval) {
      throw new Error('当前事务或工作负载状态无法生成该变更预览，请核对已有审批、副本数或版本历史。');
    }
    let proposal: ApprovalDiff;
    if (action.kind === 'increase_memory_limit') {
      if (!Number.isInteger(action.memoryMiB) || action.memoryMiB < 128 || action.memoryMiB > 2048) {
        throw new Error('内存上限预览需要明确指定 128 至 2048 MiB 之间的整数（如 768Mi 或 1Gi）。');
      }
      proposal = memoryPatch(
        id(),
        message ?? `将内存上限调整至 ${action.memoryMiB}Mi`,
        `${action.memoryMiB}Mi`,
        `基于事务诊断结论，准备将内存上限调整至 ${action.memoryMiB}Mi（待审批）。`,
      );
    } else if (action.kind === 'rollback_image') {
      proposal = rollback(id());
    } else {
      proposal = redisRestore(id());
    }
    if (message) this.routerMessage('user', message, threadId);
    this.requireApproval(threadId, proposal);
    return { proposalId: proposal.id };
  }

  private dispatchRouterTask(task: DiagnosticTask, userMessage?: string, parentThreadId?: string,
    turn?: { threadId: string; anchor: string; thinkingLevel?: ThinkingLevel; model?: string; attachments?: RouterAttachmentSummary[] }) {
    const { objective, target } = task;
    const namespace = routerNamespace;
    const pods = this.snapshot.pods.filter(pod => pod.namespace === namespace);
    const threadId = turn?.threadId ?? 'T-' + (++this.threadNumber);
    const assignment = this.workerAssignment(threadId,
      t => Boolean(t.diagnostic) && t.parentThreadId === parentThreadId && t.target === target && t.namespace === namespace);
    const thread: Thread = {
      id: threadId, ...assignment, namespace, target, alertName: objective, objective, severity: 'info',
      ...(parentThreadId && { parentThreadId }),
      ...(turn && { routerTurnThreadId: turn.anchor }),
      ...(turn?.thinkingLevel && { thinkingLevel: turn.thinkingLevel }),
      ...(turn?.model && { model: turn.model }),
      ...(turn?.attachments?.length && { attachments: turn.attachments }),
      status: 'running', createdAt: clock(), durationMs: 0, totalTokens: 0, routingMode: '人工提交 → 只读诊断',
      diagnostic: task, resourceRefs: pods.filter(pod => target === namespace || pod.deployment === target).map(pod => pod.name),
      metricsProfile: { cpuSeries: [], memorySeries: [], errorSeries: [], labels: [], limitMi: 0 },
      pendingApproval: null, postMortem: null, steps: [],
    };
    if (userMessage) this.routerMessage('user', userMessage, threadId);
    this.emit('thread.updated', thread);
    if (!turn) this.routerDispatch(thread, `已安排检查 ${target} 的${observationLabels[task.observation]}。`);
    this.add(thread.id, step('Router', 'router', '已为此诊断创建独立上下文。', {
      name: 'dispatch_worker_thread', args: { thread_id: thread.id, worker_id: thread.workerId, objective },
      output: { access: 'read_only', worker_reused: assignment.workerReused },
    }));
    this.audit(thread.id, 'Router', 'dispatch_worker_thread', target, 'READ_ONLY', 'DISPATCHED', objective);
    this.background(this.observeDiagnostic(thread, task, !turn));
    return thread.id;
  }

  private async observeDiagnostic(child: Thread, task: DiagnosticTask, reportToRouter = !child.parentThreadId) {
    await this.wait();
    const groupScope = task.target === child.namespace;
    const pods = this.snapshot.pods.filter(p => p.namespace === child.namespace && (groupScope || p.deployment === task.target));
    const podNames = new Set(pods.map(p => p.name));
    const deployments = new Set(pods.map(p => p.deployment));
    const args = { namespace: child.namespace, ...(groupScope ? {} : { deployment: child.target }) };
    let observation: NonNullable<TraceStep['toolCall']>;
    const ready = pods.filter(pod => pod.ready === '1/1');
    let summary: string;
    switch (task.observation) {
      case 'readiness':
        observation = { name: 'list_pod_readiness', args, output: {
          pods: pods.map(({ name, ready, status, restarts }) => ({ name, ready, status, restarts })),
        } };
        summary = `发现 ${pods.length} 个实例，其中 ${ready.length} 个就绪。`;
        break;
      case 'events': {
        const events = this.snapshot.events.filter(e => {
          const [kind, name] = e.object.split('/');
          return kind === 'pod' ? podNames.has(name) : deployments.has(name);
        }).slice(0, 12);
        observation = { name: 'list_k8s_events', args, output: { events } };
        summary = `读取 ${events.length} 条近期事件，其中 ${events.filter(event => event.type === 'Warning').length} 条警告。`;
        break;
      }
      case 'logs': {
        const rows = pods.map(p => ({ name: p.name, lines: this.snapshot.podLogs?.[p.name]?.slice(-3) ?? [] }));
        const lines = rows.flatMap(row => row.lines);
        observation = { name: 'tail_pod_logs', args: { ...args, tail: 3 }, output: { pods: rows } };
        summary = `读取 ${lines.length} 行日志，其中 ${lines.filter(line => ['ERROR', 'FATAL'].includes(line.level)).length} 行错误。`;
        break;
      }
      case 'rollout':
        observation = { name: 'inspect_deployment_rollout', args, output: {
          deployment: { desiredReplicas: pods.length, readyReplicas: ready.length }, images: [...new Set(pods.map(pod => pod.image))],
        } };
        summary = `当前 ${ready.length}/${pods.length} 个实例就绪。`;
        break;
      case 'endpoints':
        observation = { name: 'inspect_service_endpoints', args, output: { readyCount: ready.length, endpointCount: pods.length } };
        summary = `发现 ${ready.length} 个可用端点，共 ${pods.length} 个端点。`;
        break;
      case 'metrics': {
        const average = pods.length ? Math.round(pods.reduce((sum, pod) => sum + (parseInt(pod.cpu, 10) || 0), 0) / pods.length) : 0;
        observation = { name: 'query_workload_metrics', args, output: { averageCpuMillicores: average, sampledPods: pods.length } };
        summary = `采样 ${pods.length} 个实例，平均 CPU 用量为 ${average}m。`;
        break;
      }
    }
    this.change(child.id, { resourceRefs: [...podNames] });
    await this.streamSummary(child.id, step(child.workerId, 'worker', summary, observation));
    this.audit(child.id, child.workerId, observation.name, task.target, 'READ_ONLY', 'COMPLETED', task.objective);
    const postMortem = child.parentThreadId ? null : [
      '## 诊断记录（' + child.id + '）', '', '- 诊断目标：' + task.objective, '- ' + summary,
      '- 观测工具：`' + observation.name + '`', '', '数据来源：本地模拟事件。',
    ].join('\n');
    this.change(child.id, { status: 'resolved', routingMode: '只读检查已完成', postMortem,
      ...(child.routerTurnThreadId && { routerResult: summary }) });
    if (reportToRouter) this.routerMessage('router', summary, child.id);
    this.emit('stream.completed', { threadId: child.id, message: '只读检查完成，结果已写入独立 Trace。' });
  }

  async runWatchdogDrill() {
    if (this.drilling) throw new Error('熔断演练正在执行。');
    this.drilling = true;
    const worker = 'Worker-Drill';
    try {
      for (let n = 1; n <= 3; n++) {
        this.watchdog(worker, n === 3 ? 'CIRCUIT_BROKEN' : 'LOOP_DETECTED', n + '/3',
          n === 3 ? '连续三次相同工具调用，停止旧 Worker 并保留检查点。' : '连续重复的只读调用，记录工具指纹。');
        await this.wait();
      }
      this.watchdog(worker, 'RESUMED', '0/3', '替换 Worker 从最后检查点恢复，等待新工具结果。');
    } finally { this.drilling = false; }
  }

  cancelAll() {
    this.lifecycle.abort();
    this.lifecycle = new AbortController();
    clearInterval(this.timer);
    this.timer = undefined;
    for (const timer of this.autoReviewTimers.values()) clearTimeout(timer);
    this.autoReviewTimers.clear();
  }

  getAuthorizationPolicy(): AuthorizationPolicy {
    return structuredClone(this.snapshot.authorizationPolicy ?? { mode: 'manual', timeoutSeconds: 60 });
  }

  setActiveRelayModel(model: string): { activeModel: string } {
    return { activeModel: model };
  }

  setAuthorizationPolicy(input: AuthorizationPolicy): AuthorizationPolicy {
    const mode = input.mode;
    if (mode !== 'manual' && mode !== 'timeout_auto' && mode !== 'full_auto') {
      throw new Error('审批权限模式无效。');
    }
    const timeoutSeconds = Math.max(15, Math.min(3600, Math.round(input.timeoutSeconds)));
    const policy: AuthorizationPolicy = { mode, timeoutSeconds };
    this.emit('policy.updated', policy);
    for (const thread of this.snapshot.threads) {
      const proposal = thread.pendingApproval;
      if (!proposal || thread.status !== 'pending_approval') continue;
      if (proposal.autoReviewStatus === 'locked_manual') continue;
      if (mode === 'manual') {
        this.clearAutoReviewTimer(proposal.id);
        const nextProposal: ApprovalDiff = { ...proposal, reviewPolicy: 'manual', autoReviewStatus: 'manual' };
        delete nextProposal.autoReviewAt;
        delete nextProposal.autoReviewReason;
        this.change(thread.id, { pendingApproval: nextProposal });
        this.recordApproval(thread, nextProposal, 'pending');
      } else {
        const delayMs = mode === 'full_auto' ? 0 : timeoutSeconds * 1000;
        const autoReviewAt = new Date(Date.now() + delayMs).toISOString();
        const nextProposal: ApprovalDiff = {
          ...proposal, reviewPolicy: mode, autoReviewStatus: 'scheduled', autoReviewAt,
        };
        delete nextProposal.autoReviewReason;
        this.change(thread.id, { pendingApproval: nextProposal });
        this.recordApproval(thread, nextProposal, 'pending');
        this.scheduleAutoReview(thread.id, nextProposal, mode, delayMs);
      }
    }
    this.audit('', 'sre-admin', 'authorization_policy', 'console/authorization-policy', 'POLICY', mode,
      `权限分级调整为 ${mode}（超时 ${timeoutSeconds}s）`);
    return structuredClone(policy);
  }

  holdApproval(threadId: string, proposalId: string): { accepted: true; requestId: string; autoReviewStatus: AutoReviewStatus } {
    const { thread, proposal } = this.pending(threadId, proposalId);
    this.clearAutoReviewTimer(proposal.id);
    const nextProposal: ApprovalDiff = {
      ...proposal,
      autoReviewStatus: 'locked_manual',
      autoReviewReason: '操作员已锁定为手动审批。',
    };
    delete nextProposal.autoReviewAt;
    this.change(threadId, { pendingApproval: nextProposal });
    this.recordApproval(thread, nextProposal, 'pending');
    this.audit(threadId, 'sre-admin', proposal.toolName, thread.target, 'HIGH_RISK', 'locked_manual', `锁定自动审批：${proposal.title}`);
    return { accepted: true, requestId: proposal.id, autoReviewStatus: 'locked_manual' };
  }

  private clearAutoReviewTimer(proposalId: string) {
    const existing = this.autoReviewTimers.get(proposalId);
    if (existing) {
      clearTimeout(existing);
      this.autoReviewTimers.delete(proposalId);
    }
  }

  private scheduleAutoReview(threadId: string, proposal: ApprovalDiff, mode: 'timeout_auto' | 'full_auto', delayMs: number) {
    this.clearAutoReviewTimer(proposal.id);
    const timer = setTimeout(() => {
      this.autoReviewTimers.delete(proposal.id);
      this.background(this.runMockAutoReview(threadId, proposal.id, mode));
    }, Math.min(delayMs, 3600_000));
    this.autoReviewTimers.set(proposal.id, timer);
  }

  private async runMockAutoReview(threadId: string, proposalId: string, mode: 'timeout_auto' | 'full_auto') {
    const current = this.snapshot.threads.find(t => t.id === threadId);
    const active = current?.pendingApproval;
    if (!current || current.status !== 'pending_approval' || active?.id !== proposalId) return;
    if (active.autoReviewStatus !== 'scheduled') return;
    const reviewingProposal: ApprovalDiff = {
      ...active,
      autoReviewStatus: 'reviewing',
      autoReviewReason: '模型正在独立复核变更安全性…',
    };
    this.change(threadId, { pendingApproval: reviewingProposal });
    this.recordApproval(current, reviewingProposal, 'pending');
    await this.wait();
    const afterWait = this.snapshot.threads.find(t => t.id === threadId);
    const afterProposal = afterWait?.pendingApproval;
    if (!afterWait || afterWait.status !== 'pending_approval' || afterProposal?.id !== proposalId) return;
    if (afterProposal.autoReviewStatus !== 'reviewing') return;
    const actor = mode === 'full_auto' ? 'Model-Auto(Direct)' : 'Model-Auto(Timeout)';
    const roleLabel = mode === 'full_auto' ? '模型自动审批（全自动）' : '模型自动审批（超时接管）';
    this.commitApproval(afterWait, afterProposal, {
      actor,
      reviewRole: roleLabel,
      roleType: 'guardrail',
      thinking: `${roleLabel}通过：诊断证据与 Dry-Run 差异核验安全，自动批准执行。`,
    });
  }

  async runScenario(scenario: ChaosScenarioId): Promise<void> {
    if (scenario === 'noise-storm') {
      await this.wait();
      const rules = [
        ['TransientCPUSpike ×7', 'demo-app/nginx-ingress', '抖动窗口', '持续时间不足 5 秒，7 条告警在采样窗口内自行恢复。'],
        ['DuplicateWebhook ×5', 'demo-app/order-api', '指纹去重', '30 秒内重复收到同一指纹，拦截 5 条。'],
        ['KubeSystemProbe ×3', 'kube-system/metrics-server', '命名空间白名单', '3 条系统命名空间噪音由确定性规则丢弃。'],
      ];
      this.emit('fast_path.suppressed', { rawDelta: 15, suppressedDelta: 15,
        alerts: rules.map(([alert, target, rule, reason]) => ({ id: id(), time: clock(), alert, target, rule, reason })) });
      this.emit('stream.completed', { message: '15 条告警已拦截，Token 与 Worker 增量均为 0。' });
      return;
    }

    const subscribed = this.routes.get(scenario);
    this.emit('fast_path.suppressed', { rawDelta: 1, suppressedDelta: 0, alerts: [] });
    if (subscribed && this.thread(subscribed).status !== 'resolved') {
      const thread = this.thread(subscribed);
      this.add(thread.id, step(thread.workerId, 'worker', '后续告警命中订阅指纹，直接交给当前 Worker。', {
        name: 'route_followup', args: { fingerprint: scenario }, output: { thread_id: thread.id, router_tokens: 0 },
      }));
      return;
    }

    const seed = initialSnapshot.threads[scenario === 'oom-leak' ? 0 : scenario === 'cpu-spike' ? 1 : 2];
    const threadId = 'T-' + (++this.threadNumber);
    const assignment = this.workerAssignment(threadId,
      t => !t.diagnostic && t.alertName === seed.alertName && t.target === seed.target && t.namespace === seed.namespace);
    const { workerId } = assignment;
    const base = structuredClone(seed);
    const next = {
      ...base, id: threadId, ...assignment, createdAt: clock(), status: 'running' as const, pendingApproval: null, postMortem: null,
      routingMode: assignment.workerReused ? 'Slow Path → 复用 Worker' : 'Slow Path → Worker', durationMs: 0, totalTokens: 0, steps: [],
      resourceRefs: this.snapshot.pods.filter(p => scenario === 'redis-outage' ? p.deployment !== 'nginx-gateway' : p.deployment === 'order-api' && p.ready === '1/1').map(p => p.name),
      metricsProfile: { memorySeries: [148], cpuSeries: [24], errorSeries: [0], labels: [clock()], limitMi: 512 },
    };
    this.routes.set(scenario, threadId);
    this.emit('thread.updated', next);
    this.routerDispatch(next, 'Fast Path 放行 ' + next.alertName + '，已为 ' + next.namespace + '/' + next.target + ' 建立独立诊断事务。');
    this.add(threadId, step('Router', 'router', '有效异常进入 Slow Path，已建立隔离 Thread 和后续告警订阅。', {
      name: 'dispatch_worker_thread', args: { thread_id: threadId, worker_id: workerId, namespace: 'demo-app' }, output: { subscribed: scenario, worker_reused: assignment.workerReused },
    }, 260, 320));

    if (scenario === 'oom-leak') {
      // The demo's preloaded T-104 is a separate failing canary. New OOM incidents get their own replica identity.
      const pod = { ...initialSnapshot.pods[0], name: 'order-api-canary-' + threadId.toLowerCase(), replicaSet: 'order-api-canary', image: leakingImage, age: '8s' };
      this.change(threadId, { resourceRefs: [pod.name] });
      this.updatePods([...this.snapshot.pods, pod]);
      this.event(threadId, 'Warning', 'OOMKilled', 'pod/' + pod.name, '容器内存达到 512Mi，Exit 137。');
      this.sample(threadId, 29, 512, 42);
    } else if (scenario === 'redis-outage') {
      this.updatePods(this.snapshot.pods.map(p => p.deployment === 'redis-store' ? { ...p, ready: '0/1', status: 'Terminating', cpu: '0m', memory: '0Mi / 256Mi' } : p));
      this.sample(threadId, 16, 138, 96);
      this.event(threadId, 'Warning', 'Unhealthy', 'service/order-api', 'Redis 端点减至 0，上游 5xx 比例升至 96%。');
    } else {
      this.sample(threadId, 97, 149, 4);
      this.event(threadId, 'Warning', 'HighCPU', 'deployment/order-api', '稳定版本的实例在 512 req/s 流量下达到 97% CPU。');
    }

    await this.wait();
    const evidence = structuredClone(base.steps[1]);
    evidence.id = id(); evidence.timestamp = stamp(); evidence.role = workerId;
    if (evidence.inlineSpill) {
      evidence.inlineSpill.refId += ':' + threadId;
      if (evidence.toolCall) {
        const pod = this.thread(threadId).resourceRefs?.find(ref => ref.startsWith('order-api'));
        if (pod && 'pod_name' in evidence.toolCall.args) evidence.toolCall.args.pod_name = pod;
        evidence.toolCall.output.spill_ref_id = evidence.inlineSpill.refId;
      }
    }
    await this.streamSummary(threadId, evidence);
    await this.wait();
    if (scenario === 'cpu-spike') { await this.scaleStable(threadId); return; }
    if (scenario === 'oom-leak') {
      this.add(threadId, step(workerId, 'worker', 'QPS 接近基线，内存以 2.48 MiB/s 持续增长。Spill 堆栈指向 audit 缓冲区。', {
        name: 'query_promql', args: { target: this.thread(threadId).resourceRefs?.[0], window: '5m' }, output: { qps: 12.4, slope_mib_s: 2.48, confidence: 0.96 },
      }, 920, 560));
      await this.wait();
    }
    this.requireApproval(threadId, scenario === 'redis-outage' ? redisRestore(id()) : rollback(id()));
  }

  private requireApproval(threadId: string, proposal: ApprovalDiff) {
    const thread = this.thread(threadId);
    const policy = this.snapshot.authorizationPolicy ?? { mode: 'manual', timeoutSeconds: 60 };
    const mode = policy.mode;
    const delayMs = mode === 'full_auto' ? 0 : policy.timeoutSeconds * 1000;
    const annotatedProposal: ApprovalDiff = {
      ...proposal,
      reviewPolicy: mode,
      autoReviewStatus: mode === 'manual' ? 'manual' : 'scheduled',
      ...(mode !== 'manual' && { autoReviewAt: new Date(Date.now() + delayMs).toISOString() }),
    };
    this.add(threadId, step('Guardrail', 'guardrail', annotatedProposal.reason, {
      name: annotatedProposal.toolName, args: { resource: annotatedProposal.targetResource, proposal_id: annotatedProposal.id }, output: { decision: 'INTERCEPTED_HITL' },
    }, 64, 0));
    this.change(threadId, { status: 'pending_approval', pendingApproval: annotatedProposal, routingMode: 'Guardrail → 等待审批' });
    this.recordApproval(thread, annotatedProposal, 'pending');
    this.audit(threadId, thread.workerId, annotatedProposal.toolName, thread.target, 'HIGH_RISK', 'INTERCEPTED_HITL', annotatedProposal.title);
    this.watchdog(thread.workerId, 'SUSPENDED_HITL', '0/3', '检查点已保存，等待审批处置。');
    this.emit('approval.required', { threadId });
    if (mode === 'timeout_auto' || mode === 'full_auto') {
      this.scheduleAutoReview(threadId, annotatedProposal, mode, delayMs);
    }
  }

  private async scaleStable(threadId: string, replicas: 2 | 3 = 3, automatic = true) {
    const thread = this.thread(threadId);
    const stable = this.snapshot.pods.filter(p => p.replicaSet === 'order-api-stable');
    const template = stable[0] ?? { ...initialSnapshot.pods[1], image: stableImage };
    const additions = Array.from({ length: Math.max(0, replicas - stable.length) }, (_, n): PodStatus => ({
      ...template, name: 'order-api-rs-' + threadId.toLowerCase() + '-' + n, ready: '0/1', status: 'Pending', restarts: 0, cpu: '0m', age: '1s',
    }));
    const refs = [...stable, ...additions].map(p => p.name);
    this.change(threadId, { resourceRefs: refs });
    this.add(threadId, step(thread.workerId, 'worker', '目标为稳定版本副本组，护栏核对副本目标与上限后自动执行。', {
      name: 'k8s_scale_deployment', args: { namespace: 'demo-app', deployment: 'order-api', replicas },
      output: { stable_replicas_before: stable.length, desired: replicas, guardrail: automatic ? 'LOW_RISK_AUTO_ALLOWED' : 'HUMAN_APPROVED' },
    }, 450, 280));
    this.updatePods([...this.snapshot.pods, ...additions]);
    this.event(threadId, 'Normal', 'ScalingReplicaSet', 'deployment/order-api', '稳定版本副本 ' + stable.length + ' → ' + refs.length + '。');
    if (automatic) this.audit(threadId, thread.workerId, 'k8s_scale_deployment', 'order-api', 'LOW_RISK', 'AUTO_ALLOWED', '副本目标在自动扩容上限以内。');
    await this.wait();
    this.updatePods(this.snapshot.pods.map(p => refs.includes(p.name) ? { ...p, ready: '1/1', status: 'Running', cpu: '31m' } : p));
    this.sample(threadId, 31, 143, 0);
    this.finish(threadId, automatic ? '突发流量造成 CPU 饱和。' : '操作员审批了副本数变更。',
      '稳定版本副本由 ' + stable.length + ' 调整到 ' + refs.length + '。');
  }

  private pending(threadId: string, proposalId?: string) {
    const thread = this.thread(threadId);
    const proposal = thread.pendingApproval;
    if (thread.status !== 'pending_approval' || !proposal || (proposalId && proposalId !== proposal.id)) throw new Error('提案已更新，请查看最新 Diff。');
    return { thread, proposal };
  }

  async approveAction(threadId: string, proposalId?: string): Promise<ActionAccepted> {
    const { thread, proposal } = this.pending(threadId, proposalId);
    this.commitApproval(thread, proposal, {
      actor: 'sre-admin',
      reviewRole: 'SRE Engineer',
      roleType: 'human',
      thinking: '已批准提案：' + proposal.title,
    });
    return { accepted: true, requestId: id() };
  }

  private commitApproval(
    thread: Thread,
    proposal: ApprovalDiff,
    reviewer: { actor: string; reviewRole: string; roleType: TraceStep['roleType']; thinking: string },
  ) {
    this.clearAutoReviewTimer(proposal.id);
    this.change(thread.id, { status: 'running', pendingApproval: null, routingMode: '执行已批准的操作', taskState: 'verifying', outcome: null });
    this.recordApproval(thread, proposal, 'approved');
    this.add(thread.id, step(reviewer.reviewRole, reviewer.roleType, reviewer.thinking));
    this.routerMessage('router', '已安排执行并复查批准的变更。', thread.id);
    this.audit(thread.id, reviewer.actor, proposal.toolName, thread.target, 'HIGH_RISK',
      reviewer.roleType === 'human' ? 'HUMAN_APPROVED' : 'approved', proposal.title);
    this.watchdog(thread.workerId, 'RESUMED', '0/3', 'Worker 已恢复审批前的检查点。');
    this.background(this.applyApproved(thread, proposal));
  }

  async rejectAndReplan(threadId: string, instruction: string, proposalId?: string): Promise<ActionAccepted> {
    const { thread, proposal } = this.pending(threadId, proposalId);
    this.clearAutoReviewTimer(proposal.id);
    const stableCount = this.snapshot.pods.filter(pod => pod.replicaSet === 'order-api-stable').length;
    const revised = proposal.resolutionType === 'scale' && /(?:到|至|为)\s*[23二两三]\s*个?\s*副本/.test(instruction)
      ? scalePreview(id(), stableCount, /[3三]\s*个?\s*副本/.test(instruction) ? 3 : 2)
      : replan(id(), proposal, instruction.trim(), stableCount);
    this.change(threadId, { status: 'running', pendingApproval: null, routingMode: '人工指令 → 重新规划' });
    this.recordApproval(thread, proposal, 'rejected', instruction.trim());
    this.routerMessage('user', '驳回并重新规划：' + instruction.trim(), threadId);
    this.add(threadId, step('SRE Engineer', 'human', '驳回提案。运维指令：' + instruction.trim()));
    this.audit(threadId, 'sre-admin', 'hitl_reject_and_steer', thread.target, 'HIGH_RISK', 'REJECTED_STEERED', instruction.trim());
    this.background(this.streamRevision(thread, revised));
    return { accepted: true, requestId: id() };
  }

  private background(task: Promise<void>) {
    void task.catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) console.error('[mock-stream]', error);
    });
  }

  private async streamRevision(thread: Thread, proposal: ApprovalDiff) {
    await this.wait();
    await this.streamSummary(thread.id, step(thread.workerId, 'worker', '复核人工约束、目标资源和节点容量，生成新的变更提案。', {
      name: 'review_change', args: { proposal: proposal.id, target: proposal.targetResource, memory: proposal.memoryLimit ?? null }, output: { eligible: true, action: proposal.title },
    }, 820, 420));
    await this.wait();
    this.requireApproval(thread.id, proposal);
  }

  private async applyApproved(thread: Thread, proposal: ApprovalDiff) {
    await this.wait();
    if (proposal.resolutionType === 'scale' && proposal.replicas) {
      await this.scaleStable(thread.id, proposal.replicas, false);
      return;
    }
    const isRedis = proposal.resolutionType === 'restore_redis';
    const refs = thread.resourceRefs ?? [];
    const scope = (p: PodStatus) => isRedis ? p.deployment === 'redis-store' : refs.includes(p.name);
    const limit = proposal.memoryLimit ?? '512Mi';
    this.add(thread.id, step(thread.workerId, 'worker', '已验证提案版本及人工批准记录。执行目标变更。', {
      name: proposal.toolName, args: { resource: proposal.targetResource, proposal_id: proposal.id, ...(proposal.memoryLimit ? { memory: limit } : {}) }, output: { status: 'accepted' },
    }, 460, 160));
    this.updatePods(this.snapshot.pods.map(p => scope(p) ? {
      ...p, status: 'ContainerCreating', ready: '0/1',
      image: isRedis || proposal.memoryLimit ? p.image : stableImage,
      memory: isRedis ? '64Mi / 256Mi' : '144Mi / ' + limit,
    } : p));
    this.event(thread.id, 'Normal', 'RolloutStarted', proposal.targetResource, proposal.title);
    await this.wait();
    this.updatePods(this.snapshot.pods.map(p => scope(p) ? { ...p, status: 'Running', ready: '1/1', restarts: 0, age: '5s' } : p));
    if (proposal.memoryLimit) this.change(thread.id, { metricsProfile: { ...this.thread(thread.id).metricsProfile, limitMi: memoryMi(limit) } });
    this.sample(thread.id, 23, 144, 0);
    this.event(thread.id, 'Normal', 'Ready', proposal.targetResource, '目标副本已就绪，开始复查上游错误率。');
    this.finish(thread.id, isRedis ? 'Redis 端点不可用，导致上游 5xx。' : '镜像 v2.1-leak 的 audit 缓冲区持续增长。', proposal.title + (proposal.memoryLimit ? '。已缓解内存压力，泄漏代码仍待修复。' : '。'));
  }

  private health(threadId: string) {
    const thread = this.thread(threadId);
    const related = this.snapshot.pods.filter(p => thread.resourceRefs?.includes(p.name));
    const verified = thread.target === 'redis-store' ? related.filter(p => p.deployment === 'redis-store') : related;
    const ready = verified.filter(p => p.ready === '1/1').length;
    const redisReady = this.snapshot.pods.some(p => p.deployment === 'redis-store' && p.ready === '1/1');
    const upstreamReady = this.snapshot.pods.some(p => p.deployment === 'order-api' && p.ready === '1/1');
    const healthy = verified.length > 0 && ready === verified.length && redisReady && upstreamReady;
    const evidence = ready + '/' + verified.length + ' Ready';
    return { healthy, evidence, httpErrors: redisReady && upstreamReady ? 0 : 96 };
  }

  private finish(threadId: string, diagnosis: string, action: string) {
    const thread = this.thread(threadId);
    const { healthy, evidence, httpErrors } = this.health(threadId);
    this.add(threadId, step('Post-check', 'verify', '复查目标资源就绪状态、指标与上游 HTTP 错误率。', {
      name: 'verify_cluster_health', args: { target: thread.target }, output: { ready: evidence, http_5xx_percent: httpErrors, healthy },
    }, 380, 0));
    if (!healthy) {
      const wasWaiting = this.pendingChecks.has(threadId);
      this.pendingChecks.set(threadId, { diagnosis, action });
      this.change(threadId, { routingMode: '等待依赖就绪 → 重新验证' });
      this.sample(threadId, thread.metricsProfile.cpuSeries.at(-1) ?? 23, thread.metricsProfile.memorySeries.at(-1) ?? 143, httpErrors);
      if (!wasWaiting) this.routerMessage('router', '变更已执行，依赖健康检查尚未通过。依赖恢复后自动复查。', threadId);
      return;
    }
    this.pendingChecks.delete(threadId);
    this.sample(threadId, thread.metricsProfile.cpuSeries.at(-1) ?? 23, thread.metricsProfile.memorySeries.at(-1) ?? 143, 0);
    this.change(threadId, { status: 'resolved', routingMode: '健康复查通过', taskState: null, outcome: 'health_verified', postMortem: [
      '### 故障自愈复盘报告（' + threadId + '）', '- 根因：' + diagnosis, '- 处置：' + action,
      '- 验证：' + evidence + '，HTTP 5xx 降至 0%。', '', '数据来源：本地模拟事件。',
    ].join('\n') });
    this.routerMessage('router', '健康复查通过。' + diagnosis + ' ' + action + ' 复盘已生成。', threadId);
    this.emit('stream.completed', { threadId, message: '健康复查通过，复盘已生成。' });
  }
}

