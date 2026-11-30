import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockSseEngine } from './mockSseEngine';
import { MockApiClient } from './mockApi';
import type { DiagnosticTask } from '../types/domain';
import type { ConsoleStreamEvent } from '../types/stream';

afterEach(() => vi.useRealTimers());

describe('diagnostic child threads', () => {
  it('streams independent siblings and grandchildren while keeping the incident and workloads intact', async () => {
    vi.useFakeTimers();
    const engine = new MockSseEngine(5);
    const api = new MockApiClient(engine);
    const original = engine.getSnapshot();
    const parentId = original.threads[0].id;
    const task: DiagnosticTask = { objective: '复核 Redis 就绪状态', observation: 'readiness', target: 'redis-store' };
    const received: ConsoleStreamEvent[] = [];
    const stop = api.subscribeStream({}, event => received.push(event));
    const { threadId } = await api.createDiagnosticTask(parentId, task);
    const { threadId: sibling } = await api.createDiagnosticTask(parentId, { ...task, observation: 'logs' });
    const { threadId: nested } = await api.createDiagnosticTask(threadId, { ...task, observation: 'events' });
    expect(engine.getThread(threadId)?.status).toBe('running');
    await vi.advanceTimersByTimeAsync(250);
    stop();
    expect(engine.getThread(threadId)).toMatchObject({ parentThreadId: parentId, diagnostic: task, status: 'resolved', totalTokens: 0, pendingApproval: null });
    expect(engine.getThread(nested)?.parentThreadId).toBe(threadId);
    expect(new Set([threadId, sibling, nested].map(id => engine.getThread(id)?.workerId)).size).toBe(3);
    const final = engine.getSnapshot();
    expect(engine.getThread(parentId)).toEqual(original.threads[0]);
    expect(final.pods).toEqual(original.pods);
    expect(final.events).toEqual(original.events);
    expect(final.rawAlertCount).toBe(original.rawAlertCount);
    expect(received.filter(e => e.type === 'stream.completed')).toHaveLength(3);
    expect(final.auditLogs.filter(row => row.thread === threadId).map(row => row.tool)).toEqual(['list_pod_readiness', 'create_diagnostic_task']);
    const output = engine.getThread(threadId)?.steps.at(-1)?.toolCall?.output;
    expect(JSON.stringify(output)).toContain('redis-store');
    expect(JSON.stringify(output)).not.toContain('order-api');
  });

  it('rejects missing parents, targets and blank instructions before creating a thread', async () => {
    const api = new MockApiClient(new MockSseEngine(5));
    const before = await api.getConsoleSnapshot();
    const task: DiagnosticTask = { objective: '核查', target: 'redis-store', observation: 'logs' };
    await expect(api.createDiagnosticTask('unknown', task)).rejects.toThrow();
    await expect(api.createDiagnosticTask('T-104', { ...task, target: 'kube-system' })).rejects.toThrow();
    await expect(api.createDiagnosticTask('T-104', { ...task, objective: ' ' })).rejects.toThrow();
    expect((await api.getConsoleSnapshot()).threads).toEqual(before.threads);
  });
});
