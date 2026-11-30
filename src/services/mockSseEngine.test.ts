import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockSseEngine } from './mockSseEngine';
import { consoleReducer, createInitialState } from '../state/consoleReducer';

afterEach(() => vi.useRealTimers());

describe('MockSseEngine', () => {
  it('suppresses all 15 noise alerts without charging a token or allocating a worker', async () => {
    const engine = new MockSseEngine(0);
    const before = engine.getSnapshot();
    const types: string[] = [];
    const unsubscribe = engine.subscribe({}, event => types.push(event.type));
    await engine.runScenario('noise-storm');
    unsubscribe();
    expect(types).toEqual(['fast_path.suppressed', 'stream.completed']);
    expect(engine.getSnapshot()).toMatchObject({ rawAlertCount: 57, suppressedCount: 53, threads: before.threads });
  });

  it('scales the stable revision from 1 to 3 Ready and preserves the independent failing canary', async () => {
    const engine = new MockSseEngine(0);
    const before = engine.getSnapshot();
    const canary = before.pods.find(p => p.status === 'OOMKilled');
    await Promise.all([engine.runScenario('cpu-spike'), engine.runScenario('oom-leak')]);
    const after = engine.getSnapshot();
    const thread = after.threads.find(t => t.id === 'T-105')!;
    const replicas = after.pods.filter(p => thread.resourceRefs?.includes(p.name));
    expect(replicas).toHaveLength(3);
    expect(replicas.every(p => p.ready === '1/1')).toBe(true);
    expect(after.pods).toContainEqual(canary);
    expect(after.threads[0].pendingApproval?.resolutionType).toBe('rollback');
    expect(thread.steps.at(-1)?.toolCall?.output).toMatchObject({ ready: '3/3 Ready', healthy: true });
  });

  it('does not allocate a second thread for subsequent alerts from the same live incident', async () => {
    const engine = new MockSseEngine(0);
    await Promise.all([engine.runScenario('oom-leak'), engine.runScenario('oom-leak')]);
    const thread = engine.getSnapshot().threads[0];
    expect(engine.getSnapshot().threads).toHaveLength(4);
    expect(thread.steps.filter(s => s.roleType === 'router')).toHaveLength(1);
    expect(thread.steps.find(s => s.toolCall?.name === 'route_followup')?.tokens).toBe(0);
  });

  it('retains human instruction, versions the diff, rejects stale approvals and verifies the actual memory quantity', async () => {
    vi.useFakeTimers();
    const engine = new MockSseEngine(50);
    const threadId = 'T-104';
    const old = engine.getThread(threadId)!.pendingApproval!.id;
    await expect(engine.rejectAndReplan(threadId, '一个不支持的操作', old)).rejects.toThrow('目标内存上限');
    expect(engine.getThread(threadId)!.pendingApproval!.id).toBe(old);
    await engine.rejectAndReplan(threadId, '仅将内存 Limit 提升到 768Mi', old);
    await vi.advanceTimersByTimeAsync(500);
    const thread = engine.getThread(threadId)!;
    const proposal = thread.pendingApproval!;
    expect(proposal.id).not.toBe(old);
    expect(proposal.memoryLimit).toBe('768Mi');
    expect(proposal.yamlDiff.find(l => l.kind === 'add')?.text).toContain('768Mi');
    expect(thread.steps.some(s => s.roleType === 'human' && s.thinking?.includes('768Mi'))).toBe(true);
    await expect(engine.approveAction(threadId, old)).rejects.toThrow('提案已更新');
    await engine.approveAction(threadId, proposal.id);
    await expect(engine.approveAction(threadId, proposal.id)).rejects.toThrow('提案已更新');
    await vi.advanceTimersByTimeAsync(110);
    const final = engine.getThread(threadId)!;
    expect(final.status).toBe('resolved');
    expect(final.postMortem).toContain('768Mi');
    expect(final.metricsProfile.limitMi).toBe(768);
    expect(engine.getSnapshot().pods.find(p => final.resourceRefs?.includes(p.name))?.memory).toContain('768Mi');
  });

  it('suspends stateful recovery and restores only Redis after approval', async () => {
    vi.useFakeTimers();
    const engine = new MockSseEngine(50);
    const before = engine.getSnapshot().pods.filter(p => p.deployment === 'order-api');
    const run = engine.runScenario('redis-outage');
    await vi.advanceTimersByTimeAsync(800);
    await run;
    const thread = engine.getSnapshot().threads[0];
    expect(thread.pendingApproval?.resolutionType).toBe('restore_redis');
    expect(engine.getSnapshot().pods.find(p => p.deployment === 'redis-store')!.ready).toBe('0/1');
    await engine.approveAction(thread.id, thread.pendingApproval!.id);
    await vi.advanceTimersByTimeAsync(150);
    expect(engine.getSnapshot().pods.find(p => p.deployment === 'redis-store')!.ready).toBe('1/1');
    expect(engine.getSnapshot().pods.filter(p => p.deployment === 'order-api')).toEqual(before);
    expect(engine.getThread(thread.id)?.status).toBe('resolved');
  });

  it('provides every numbered spill line through distinct contiguous pages and retains diagnostic evidence', async () => {
    const engine = new MockSseEngine(0);
    const lines: number[] = [];
    let page = (await engine.getSpillLog('spill-9a3f'))!;
    expect(page.lines.some(l => l.text.includes('MemoryError'))).toBe(true);
    for (;;) {
      lines.unshift(...page.lines.map(l => l.number));
      if (!page.nextCursor) break;
      page = (await engine.getSpillLog('spill-9a3f', page.nextCursor))!;
    }
    expect(lines).toEqual(Array.from({ length: 2421 }, (_, i) => i + 1));
    await expect(engine.getSpillLog('spill-9a3f', '-1')).rejects.toThrow('游标');
  });

  it('holds verification while a separate downstream incident is open and rechecks it after Redis approval', async () => {
    vi.useFakeTimers();
    const engine = new MockSseEngine(40);
    const runs = Promise.all([engine.runScenario('cpu-spike'), engine.runScenario('redis-outage')]);
    await vi.advanceTimersByTimeAsync(1000);
    await runs;
    expect(engine.getThread('T-105')!.steps.at(-1)?.toolCall?.output).toMatchObject({ healthy: false, http_5xx_percent: 96 });
    await engine.approveAction('T-106');
    await vi.advanceTimersByTimeAsync(200);
    expect(engine.getThread('T-105')!.status).toBe('resolved');
    expect(engine.getThread('T-106')!.status).toBe('resolved');
  });

  it('replays events after a snapshot cursor and ignores duplicates when projecting state', async () => {
    const engine = new MockSseEngine(0);
    const before = engine.getSnapshot();
    await engine.runScenario('noise-storm');
    let state = createInitialState(before);
    const stop = engine.subscribe({ afterId: before.cursor }, event => {
      state = consoleReducer(state, { type: 'stream.event', event });
      state = consoleReducer(state, { type: 'stream.event', event });
    });
    stop();
    expect(state.snapshot).toEqual(engine.getSnapshot());
  });

  it('emits bounded live logs, metric samples and heartbeats only while a subscriber is present', async () => {
    vi.useFakeTimers();
    const engine = new MockSseEngine();
    const seen: string[] = [];
    const stop = engine.subscribe({}, event => seen.push(event.type));
    await vi.advanceTimersByTimeAsync(4100);
    expect(seen).toContain('metrics.sample');
    expect(seen).toContain('watchdog.updated');
    expect(engine.getSnapshot().podLogs?.['order-api-7f8b9c-x9k2p']).toHaveLength(3);
    stop();
    const last = engine.getSnapshot().cursor;
    await vi.advanceTimersByTimeAsync(2100);
    expect(engine.getSnapshot().cursor).toBe(last);
  });

  it('performs the loop circuit-breaker drill independently of live workloads', async () => {
    const engine = new MockSseEngine(0);
    const before = engine.getSnapshot();
    await engine.runWatchdogDrill();
    const after = engine.getSnapshot();
    expect(after.watchdogLogs.filter(l => l.worker === 'Worker-Drill').map(l => l.status)).toEqual(['RESUMED', 'CIRCUIT_BROKEN', 'LOOP_DETECTED', 'LOOP_DETECTED']);
    expect(after.pods).toEqual(before.pods);
  });

  it('settles cancelled timers without publishing additional events', async () => {
    const engine = new MockSseEngine(300);
    const pending = engine.runScenario('oom-leak');
    engine.cancelAll();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('supports previous container logs and cross-strategy replan switching in mock mode', async () => {
    vi.useFakeTimers();
    const engine = new MockSseEngine(0);
    expect(engine.getPodLogs('order-api-5c2a1d-m4q8r', true)).toMatchObject({ previous: true, unavailable: 'previous_not_found', lines: [] });
    const crashLogs = engine.getPodLogs('order-api-7f8b9c-x9k2p', true);
    expect(crashLogs.previous).toBe(true);
    expect(crashLogs.lines.some(line => line.level === 'FATAL' && line.text.includes('OOMKilled'))).toBe(true);

    const old = engine.getThread('T-104')!.pendingApproval!.id;
    await engine.rejectAndReplan('T-104', '改用先将稳定副本扩至 2 个副本承接流量', old);
    await vi.runAllTimersAsync();
    const scaled = engine.getThread('T-104')!.pendingApproval!;
    expect(scaled.resolutionType).toBe('scale');
    expect(scaled.replicas).toBe(2);

    await engine.rejectAndReplan('T-104', '改为提升内存至 768Mi', scaled.id);
    await vi.runAllTimersAsync();
    expect(engine.getThread('T-104')!.pendingApproval!.memoryLimit).toBe('768Mi');
  });

  it('supports timeout_auto countdown, holdApproval lock, and full_auto execution in mock mode', async () => {
    vi.useFakeTimers();
    const engine = new MockSseEngine(20);
    engine.setAuthorizationPolicy({ mode: 'timeout_auto', timeoutSeconds: 15 });
    const p1 = engine.getThread('T-104')!.pendingApproval!;
    expect(p1.autoReviewStatus).toBe('scheduled');

    engine.holdApproval('T-104', p1.id);
    expect(engine.getThread('T-104')!.pendingApproval!.autoReviewStatus).toBe('locked_manual');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(engine.getThread('T-104')!.status).toBe('pending_approval');

    engine.setAuthorizationPolicy({ mode: 'full_auto', timeoutSeconds: 15 });
    const scenarioRun = engine.runScenario('redis-outage');
    await vi.advanceTimersByTimeAsync(400);
    await scenarioRun;
    const redisThread = engine.getSnapshot().threads[0];
    expect(redisThread.status).toBe('resolved');
    expect(redisThread.steps.some((s) => s.roleType === 'guardrail' && s.role.includes('全自动'))).toBe(true);
  });
});

