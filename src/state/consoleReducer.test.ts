import { describe, expect, it } from 'vitest';
import { initialSnapshot } from '../services/mockData';
import { consoleReducer, createInitialState } from './consoleReducer';

describe('consoleReducer', () => {
  it('keeps the replica table and readiness events in sync when a pod snapshot arrives', () => {
    const state = createInitialState(structuredClone(initialSnapshot));
    const orderApi = state.snapshot.pods.filter((pod) => pod.deployment === 'order-api');
    const threeReadyPods = Array.from({ length: 3 }, (_, index) => ({
      ...orderApi[1], name: `order-api-${index}`, ready: '1/1', status: 'Running',
    }));
    const next = consoleReducer(state, {
      type: 'stream.event',
      event: { id: 'pods-1', timestamp: '2026-11-24T00:00:00Z', type: 'pod.updated', payload: [...threeReadyPods, ...state.snapshot.pods.filter((pod) => pod.deployment !== 'order-api')] },
    });

    expect(next.snapshot.pods.filter((pod) => pod.deployment === 'order-api')).toHaveLength(3);
    expect(next.snapshot.pods.filter((pod) => pod.deployment === 'order-api').every((pod) => pod.ready === '1/1')).toBe(true);
  });

  it('increments the Fast Path counters without creating a new thread', () => {
    const state = createInitialState(structuredClone(initialSnapshot));
    const threadCount = state.snapshot.threads.length;
    const next = consoleReducer(state, {
      type: 'stream.event',
      event: { id: 'noise-1', timestamp: '2026-11-24T00:00:00Z', type: 'fast_path.suppressed', payload: { rawDelta: 15, suppressedDelta: 15, alerts: [] } },
    });

    expect(next.snapshot.rawAlertCount).toBe(57);
    expect(next.snapshot.suppressedCount).toBe(53);
    expect(next.snapshot.threads).toHaveLength(threadCount);
  });

  it('updates persisted subagent replies on their parent incident', () => {
    const state = createInitialState(structuredClone(initialSnapshot));
    const parent = state.snapshot.threads[0];
    const event = {
      id: 'agent-1', timestamp: '2026-11-24T00:00:01Z', type: 'agent.updated' as const,
      payload: {
        threadId: parent.id,
        agentTeam: [{
          id: 'agent-child-private-id', role: 'diagnostician' as const, label: '现象诊断',
          status: 'completed' as const, totalTokens: 120,
          summary: '已读取目标工作负载状态。',
        }],
      },
    };

    const next = consoleReducer(state, { type: 'stream.event', event });
    const updated = next.snapshot.threads.find(thread => thread.id === parent.id);
    expect(updated?.agentTeam?.[0]).toMatchObject({
      id: 'agent-child-private-id', status: 'completed', totalTokens: 120,
    });
    expect(consoleReducer(next, { type: 'stream.event', event })).toBe(next);
    expect(next.snapshot.threads).toHaveLength(state.snapshot.threads.length);
  });

  it('deduplicates auditLogs by id and bounds auditLogs and routerTimeline growth', () => {
    const base = structuredClone(initialSnapshot);
    base.cursor = '100';
    let state = createInitialState(base);

    // Policy update via dedicated action keeps snapshot.cursor untouched
    const withPolicy = consoleReducer(state, {
      type: 'policy.set',
      policy: { mode: 'full_auto', timeoutSeconds: 30 },
    });
    expect(withPolicy.snapshot.authorizationPolicy).toEqual({ mode: 'full_auto', timeoutSeconds: 30 });
    expect(withPolicy.snapshot.cursor).toBe('100');

    // Duplicate audit id across distinct event ids should deduplicate
    state = consoleReducer(state, {
      type: 'stream.event',
      event: {
        id: 'ev-a1', timestamp: '2026-11-24T00:00:01Z', type: 'audit.appended',
        payload: { id: 'audit-dup', time: '00:00:01', actor: 'sre', thread: 'T-104', tool: 't', target: 'order-api', risk: 'READ_ONLY', decision: 'COMPLETED', detail: 'first' },
      },
    });
    state = consoleReducer(state, {
      type: 'stream.event',
      event: {
        id: 'ev-a2', timestamp: '2026-11-24T00:00:02Z', type: 'audit.appended',
        payload: { id: 'audit-dup', time: '00:00:02', actor: 'sre', thread: 'T-104', tool: 't', target: 'order-api', risk: 'READ_ONLY', decision: 'COMPLETED', detail: 'updated' },
      },
    });
    expect(state.snapshot.auditLogs.filter(a => a.id === 'audit-dup')).toHaveLength(1);
    expect(state.snapshot.auditLogs[0].detail).toBe('updated');

    // Cap auditLogs at 300
    for (let i = 0; i < 320; i++) {
      state = consoleReducer(state, {
        type: 'stream.event',
        event: {
          id: `ev-cap-${i}`, timestamp: '2026-11-24T00:00:03Z', type: 'audit.appended',
          payload: { id: `audit-${i}`, time: '00:00:03', actor: 'sre', thread: 'T-104', tool: 't', target: 'order-api', risk: 'READ_ONLY', decision: 'COMPLETED', detail: `row-${i}` },
        },
      });
    }
    expect(state.snapshot.auditLogs.length).toBeLessThanOrEqual(300);

    // Cap routerTimeline at 500
    for (let i = 0; i < 520; i++) {
      state = consoleReducer(state, {
        type: 'stream.event',
        event: {
          id: `ev-rt-${i}`, timestamp: '2026-11-24T00:00:04Z', type: 'router.item',
          payload: { id: `rt-${i}`, kind: 'message', role: 'router', text: `msg-${i}`, timestamp: '00:00:04' },
        },
      });
    }
    expect((state.snapshot.routerTimeline ?? []).length).toBeLessThanOrEqual(500);
  });
});
