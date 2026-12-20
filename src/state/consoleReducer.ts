import type { AuthorizationPolicy, ConsoleSnapshot, MetricsSample, Thread } from '../types/domain';
import type { ConsoleStreamEvent } from '../types/stream';

const MAX_AUDIT_LOGS = 300;
const MAX_ROUTER_TIMELINE = 500;
const MAX_THREADS = 200;
const MAX_RECENT_IDS = 512;

export interface ConsoleState {
  snapshot: ConsoleSnapshot;
  selectedThreadId: string;
  metrics: Record<string, MetricsSample[]>;
  recentIds: string[];
}
export type ConsoleAction =
  | { type: 'stream.event'; event: ConsoleStreamEvent }
  | { type: 'thread.select'; threadId: string }
  | { type: 'policy.set'; policy: AuthorizationPolicy }
  | { type: 'snapshot.replace'; snapshot: ConsoleSnapshot };

function profileToSamples(thread: Thread): MetricsSample[] {
  const { cpuSeries, memorySeries, errorSeries, timestamps } = thread.metricsProfile;
  return cpuSeries.map((cpuPercent, index) => ({
    timestamp: timestamps?.[index] ?? Date.now() - (cpuSeries.length - 1 - index) * 15_000,
    cpuPercent, memoryMi: memorySeries[index] ?? 0, errorPercent: errorSeries[index] ?? 0,
  }));
}

function hasRecentId(ids: readonly string[], target: string): boolean {
  for (let i = ids.length - 1; i >= 0; i--) {
    if (ids[i] === target) return true;
  }
  return false;
}

function replaceAt<T>(items: readonly T[], index: number, value: T): T[] {
  const copy = items.slice();
  copy[index] = value;
  return copy;
}

function prependUniqueById<T extends { id: string }>(items: readonly T[], next: T, limit: number): T[] {
  const result: T[] = [next];
  for (let i = 0; i < items.length && result.length < limit; i++) {
    const item = items[i];
    if (item.id !== next.id) result.push(item);
  }
  return result;
}

export function createInitialState(snapshot: ConsoleSnapshot): ConsoleState {
  return {
    snapshot, selectedThreadId: snapshot.threads[0]?.id ?? '', recentIds: snapshot.cursor ? [snapshot.cursor] : [],
    metrics: Object.fromEntries(snapshot.threads.map((thread) => [thread.id, profileToSamples(thread)])),
  };
}

export function consoleReducer(state: ConsoleState, action: ConsoleAction): ConsoleState {
  if (action.type === 'snapshot.replace') {
    const next = createInitialState(action.snapshot);
    if (next.snapshot.threads.some((thread) => thread.id === state.selectedThreadId)) next.selectedThreadId = state.selectedThreadId;
    return next;
  }
  if (action.type === 'thread.select') {
    return state.selectedThreadId === action.threadId ? state : { ...state, selectedThreadId: action.threadId };
  }
  if (action.type === 'policy.set') {
    return { ...state, snapshot: { ...state.snapshot, authorizationPolicy: action.policy } };
  }
  const eventId = action.event.id;
  if (hasRecentId(state.recentIds, eventId)) return state;
  const next = applyEvent(state, action.event);
  const recentIds = state.recentIds.length >= MAX_RECENT_IDS
    ? [...state.recentIds.slice(-(MAX_RECENT_IDS - 1)), eventId]
    : [...state.recentIds, eventId];
  return { ...next, snapshot: { ...next.snapshot, cursor: eventId }, recentIds };
}

function applyEvent(state: ConsoleState, event: ConsoleStreamEvent): ConsoleState {
  const snapshot = state.snapshot;
  switch (event.type) {
    case 'router.item': {
      const timeline = snapshot.routerTimeline ?? [];
      const index = timeline.findIndex(item => item.id === event.payload.id);
      const updated = index < 0 ? [...timeline, event.payload] : replaceAt(timeline, index, event.payload);
      const routerTimeline = updated.length > MAX_ROUTER_TIMELINE ? updated.slice(-MAX_ROUTER_TIMELINE) : updated;
      return { ...state, snapshot: { ...snapshot, routerTimeline } };
    }
    case 'thread.updated': {
      const thread = event.payload;
      const existingIndex = snapshot.threads.findIndex(item => item.id === thread.id);
      const exists = existingIndex >= 0;
      const merged = exists ? replaceAt(snapshot.threads, existingIndex, thread) : [thread, ...snapshot.threads];
      const threads = merged.length > MAX_THREADS ? merged.slice(0, MAX_THREADS) : merged;
      const nextMetrics = exists && !thread.metricsProfile.timestamps ? state.metrics :
        { ...state.metrics, [thread.id]: profileToSamples(thread) };
      let metrics = nextMetrics;
      if (merged.length > MAX_THREADS) {
        const keptIds = new Set(threads.map(item => item.id));
        metrics = Object.fromEntries(Object.entries(nextMetrics).filter(([id]) => keptIds.has(id)));
      }
      return { ...state, snapshot: { ...snapshot, threads }, metrics, selectedThreadId: state.selectedThreadId || thread.id };
    }
    case 'agent.updated': {
      const { threadId, agentTeam } = event.payload;
      const index = snapshot.threads.findIndex(thread => thread.id === threadId);
      if (index < 0) return state;
      const threads = replaceAt(snapshot.threads, index, { ...snapshot.threads[index], agentTeam });
      return { ...state, snapshot: { ...snapshot, threads } };
    }
    case 'trace.step': {
      const { threadId, step } = event.payload;
      const index = snapshot.threads.findIndex(thread => thread.id === threadId);
      if (index < 0) return state;
      const target = snapshot.threads[index];
      if (target.steps.some(item => item.id === step.id)) return state;
      const updated: Thread = {
        ...target,
        steps: [...target.steps, step],
        durationMs: target.durationMs + step.latencyMs,
        totalTokens: target.totalTokens + step.tokens,
      };
      return { ...state, snapshot: { ...snapshot, threads: replaceAt(snapshot.threads, index, updated) } };
    }
    case 'pod.updated':
      return { ...state, snapshot: { ...snapshot, pods: event.payload } };
    case 'trace.delta': {
      const { threadId, stepId, text } = event.payload;
      const index = snapshot.threads.findIndex(thread => thread.id === threadId);
      if (index < 0) return state;
      const target = snapshot.threads[index];
      const stepIndex = target.steps.findIndex(step => step.id === stepId);
      if (stepIndex < 0) return state;
      const prevStep = target.steps[stepIndex];
      const updatedStep = { ...prevStep, thinking: (prevStep.thinking ?? '') + text };
      const updatedThread = { ...target, steps: replaceAt(target.steps, stepIndex, updatedStep) };
      return { ...state, snapshot: { ...snapshot, threads: replaceAt(snapshot.threads, index, updatedThread) } };
    }
    case 'pod.log': {
      const { podName, line } = event.payload;
      const logs = snapshot.podLogs ?? {};
      const prev = logs[podName] ?? [];
      const nextLogs = prev.length >= 100 ? [...prev.slice(-99), line] : [...prev, line];
      return { ...state, snapshot: { ...snapshot, podLogs: { ...logs, [podName]: nextLogs } } };
    }
    case 'k8s.event':
      return { ...state, snapshot: { ...snapshot, events: prependUniqueById(snapshot.events, event.payload, 100) } };
    case 'metrics.sample': {
      const { threadId, sample } = event.payload;
      const prevSeries = state.metrics[threadId] ?? [];
      const series = prevSeries.length >= 24 ? [...prevSeries.slice(-23), sample] : [...prevSeries, sample];
      const nextMetrics = { ...state.metrics, [threadId]: series };
      const index = snapshot.threads.findIndex(thread => thread.id === threadId);
      if (index < 0) return { ...state, metrics: nextMetrics };
      const target = snapshot.threads[index];
      const updatedThread: Thread = {
        ...target,
        metricsProfile: {
          limitMi: target.metricsProfile.limitMi,
          cpuSeries: series.map(s => s.cpuPercent),
          memorySeries: series.map(s => s.memoryMi),
          errorSeries: series.map(s => s.errorPercent),
          labels: series.map(s => new Date(s.timestamp).toLocaleTimeString('en-GB')),
          timestamps: series.map(s => s.timestamp),
        },
      };
      return { ...state, snapshot: { ...snapshot, threads: replaceAt(snapshot.threads, index, updatedThread) }, metrics: nextMetrics };
    }
    case 'fast_path.suppressed': {
      const { rawDelta, suppressedDelta, alerts } = event.payload;
      const incomingIds = new Set(alerts.map(item => item.id));
      const deduped = [...alerts, ...snapshot.suppressedAlerts.filter(item => !incomingIds.has(item.id))].slice(0, 200);
      return {
        ...state,
        snapshot: {
          ...snapshot,
          rawAlertCount: snapshot.rawAlertCount + rawDelta,
          suppressedCount: snapshot.suppressedCount + suppressedDelta,
          suppressedAlerts: deduped,
        },
      };
    }
    case 'audit.appended':
      return {
        ...state,
        snapshot: {
          ...snapshot,
          auditLogs: prependUniqueById(snapshot.auditLogs, event.payload, MAX_AUDIT_LOGS),
        },
      };
    case 'watchdog.updated':
      return { ...state, snapshot: { ...snapshot, watchdogLogs: prependUniqueById(snapshot.watchdogLogs, event.payload, 100) } };
    case 'policy.updated': {
      const payload = event.payload;
      if (payload && typeof payload === 'object' && 'notificationSettings' in payload) {
        return { ...state, snapshot: { ...snapshot, notificationSettings: payload.notificationSettings } };
      }
      return { ...state, snapshot: { ...snapshot, authorizationPolicy: payload } };
    }
    case 'approval.required':
    case 'stream.completed':
      return state;
  }
}
