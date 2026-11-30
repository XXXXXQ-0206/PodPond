import type { ConsoleSnapshot, MetricsSample, Thread } from '../types/domain';
import type { ConsoleStreamEvent } from '../types/stream';

export interface ConsoleState {
  snapshot: ConsoleSnapshot;
  selectedThreadId: string;
  metrics: Record<string, MetricsSample[]>;
  recentIds: string[];
}
export type ConsoleAction =
  | { type: 'stream.event'; event: ConsoleStreamEvent }
  | { type: 'thread.select'; threadId: string }
  | { type: 'snapshot.replace'; snapshot: ConsoleSnapshot };

function profileToSamples(thread: Thread): MetricsSample[] {
  const { cpuSeries, memorySeries, errorSeries, timestamps } = thread.metricsProfile;
  return cpuSeries.map((cpuPercent, index) => ({
    timestamp: timestamps?.[index] ?? Date.now() - (cpuSeries.length - 1 - index) * 15_000,
    cpuPercent, memoryMi: memorySeries[index] ?? 0, errorPercent: errorSeries[index] ?? 0,
  }));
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
  if (action.type === 'thread.select') return { ...state, selectedThreadId: action.threadId };
  if (state.recentIds.includes(action.event.id)) return state;
  const next = applyEvent(state, action.event);
  return { ...next, snapshot: { ...next.snapshot, cursor: action.event.id }, recentIds: [...state.recentIds.slice(-511), action.event.id] };
}

function applyEvent(state: ConsoleState, event: ConsoleStreamEvent): ConsoleState {
  const snapshot = state.snapshot;
  switch (event.type) {
    case 'router.item': {
      const timeline = snapshot.routerTimeline ?? [];
      const index = timeline.findIndex(item => item.id === event.payload.id);
      const routerTimeline = index < 0 ? [...timeline, event.payload] :
        timeline.map((item, position) => position === index ? event.payload : item);
      return { ...state, snapshot: { ...snapshot, routerTimeline } };
    }
    case 'thread.updated': {
      const thread = event.payload;
      const exists = snapshot.threads.some((item) => item.id === thread.id);
      const threads = exists ? snapshot.threads.map((item) => item.id === thread.id ? thread : item) : [thread, ...snapshot.threads];
      const metrics = exists && !thread.metricsProfile.timestamps ? state.metrics :
        { ...state.metrics, [thread.id]: profileToSamples(thread) };
      return { ...state, snapshot: { ...snapshot, threads }, metrics, selectedThreadId: state.selectedThreadId || thread.id };
    }
    case 'agent.updated': {
      const { threadId, agentTeam } = event.payload;
      const threads = snapshot.threads.map(thread => thread.id === threadId ? { ...thread, agentTeam } : thread);
      return threads.some(thread => thread.id === threadId)
        ? { ...state, snapshot: { ...snapshot, threads } } : state;
    }
    case 'trace.step': {
      const { threadId, step } = event.payload;
      const threads = snapshot.threads.map((thread) => {
        if (thread.id !== threadId || thread.steps.some((item) => item.id === step.id)) return thread;
        return { ...thread, steps: [...thread.steps, step], durationMs: thread.durationMs + step.latencyMs, totalTokens: thread.totalTokens + step.tokens };
      });
      return { ...state, snapshot: { ...snapshot, threads } };
    }
    case 'pod.updated':
      return { ...state, snapshot: { ...snapshot, pods: event.payload } };
    case 'trace.delta': {
      const { threadId, stepId, text } = event.payload;
      const threads = snapshot.threads.map(thread => thread.id !== threadId ? thread : {
        ...thread, steps: thread.steps.map(step => step.id === stepId ? { ...step, thinking: (step.thinking ?? '') + text } : step),
      });
      return { ...state, snapshot: { ...snapshot, threads } };
    }
    case 'pod.log': {
      const { podName, line } = event.payload;
      const logs = snapshot.podLogs ?? {};
      return { ...state, snapshot: { ...snapshot, podLogs: { ...logs, [podName]: [...(logs[podName] ?? []).slice(-99), line] } } };
    }
    case 'k8s.event':
      return { ...state, snapshot: { ...snapshot, events: [event.payload, ...snapshot.events.filter(item => item.id !== event.payload.id)].slice(0, 100) } };
    case 'metrics.sample': {
      const { threadId, sample } = event.payload;
      const series = [...(state.metrics[threadId] ?? []), sample].slice(-24);
      const threads = snapshot.threads.map((thread) => thread.id !== threadId ? thread : { ...thread, metricsProfile: {
        limitMi: thread.metricsProfile.limitMi,
        cpuSeries: series.map((s) => s.cpuPercent), memorySeries: series.map((s) => s.memoryMi),
        errorSeries: series.map((s) => s.errorPercent), labels: series.map((s) => new Date(s.timestamp).toLocaleTimeString('en-GB')),
        timestamps: series.map((s) => s.timestamp),
      } });
      return { ...state, snapshot: { ...snapshot, threads }, metrics: { ...state.metrics, [threadId]: series } };
    }
    case 'fast_path.suppressed': {
      const { rawDelta, suppressedDelta, alerts } = event.payload;
      return { ...state, snapshot: { ...snapshot, rawAlertCount: snapshot.rawAlertCount + rawDelta,
        suppressedCount: snapshot.suppressedCount + suppressedDelta, suppressedAlerts: [...alerts, ...snapshot.suppressedAlerts].slice(0, 200) } };
    }
    case 'audit.appended':
      return { ...state, snapshot: { ...snapshot, auditLogs: [event.payload, ...snapshot.auditLogs] } };
    case 'watchdog.updated':
      return { ...state, snapshot: { ...snapshot, watchdogLogs: [event.payload, ...snapshot.watchdogLogs.filter(item => item.id !== event.payload.id)].slice(0, 100) } };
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

