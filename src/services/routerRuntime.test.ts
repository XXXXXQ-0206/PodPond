import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RouterTimelineItem } from '../types/domain';
import { consoleReducer, createInitialState } from '../state/consoleReducer';
import { MockApiClient } from './mockApi';
import { MockSseEngine } from './mockSseEngine';

const approvals = (items: RouterTimelineItem[] = []) => items.filter(item => item.kind === 'approval');

afterEach(() => vi.useRealTimers());

describe('global Router', () => {
  it('runs a batch concurrently and reuses an idle Worker with a fresh transaction', async () => {
    vi.useFakeTimers();
    const api = new MockApiClient(new MockSseEngine(10));
    const original = await api.getConsoleSnapshot();
    const input = ['检查 Redis 端点', '查看 order-api 近期事件'];
    const { threadIds: [redis, order] } = await api.submitRouterTasks({ objectives: input });
    const [redisRun, orderRun] = await Promise.all([api.getThread(redis), api.getThread(order)]);
    expect(redisRun).toMatchObject({ status: 'running', target: 'redis-store', objective: input[0] });
    expect(orderRun).toMatchObject({ status: 'running', target: 'order-api', objective: input[1] });
    expect(redisRun.workerId).not.toBe(orderRun.workerId);
    await vi.advanceTimersByTimeAsync(200);

    const { threadIds: [repeat] } = await api.submitRouterTasks({ objectives: ['复查 redis-store 日志'] });
    expect(repeat).not.toBe(redis);
    expect(await api.getThread(repeat)).toMatchObject({ workerId: redisRun.workerId, workerReused: true, status: 'running' });
    await api.submitRouterTasks({ threadId: repeat, objectives: ['请关注最近一条记录'] });
    await vi.advanceTimersByTimeAsync(200);
    const repeated = await api.getThread(repeat);
    const finished = await api.getThread(redis);
    expect(repeated.steps.some(step => step.thinking === '请关注最近一条记录')).toBe(true);
    expect(finished.steps.some(step => step.thinking === '请关注最近一条记录')).toBe(false);
    const snapshot = await api.getConsoleSnapshot();
    expect(snapshot.pods).toEqual(original.pods);
    const dispatches = snapshot.routerTimeline?.filter(item => item.kind === 'dispatch' && [redis, order, repeat].includes(item.threadId)) ?? [];
    expect(dispatches).toHaveLength(3);
    for (const item of dispatches) expect(item.timestamp).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
  });

  it('replays approval cards and keeps replan history while a separate incident proceeds', async () => {
    vi.useFakeTimers();
    const engine = new MockSseEngine(30);
    const initial = engine.getSnapshot();
    const oomId = 'T-104';
    const prior = engine.getThread(oomId)!.pendingApproval!;
    const redisRun = engine.runScenario('redis-outage');
    await engine.rejectAndReplan(oomId, '仅将内存 Limit 增至 1Gi', prior.id);
    await vi.advanceTimersByTimeAsync(400);
    await redisRun;
    const redisId = 'T-105';
    const newOom = engine.getThread(oomId)!.pendingApproval!;
    const redis = engine.getThread(redisId)!.pendingApproval!;
    expect(newOom.id).not.toBe(prior.id);
    await expect(engine.approveAction(oomId, prior.id)).rejects.toThrow('提案已更新');
    await engine.approveAction(redisId, redis.id);
    await vi.advanceTimersByTimeAsync(100);
    expect(engine.getThread(redisId)?.status).toBe('resolved');
    expect(engine.getThread(oomId)?.pendingApproval?.id).toBe(newOom.id);

    let projection = createInitialState(initial);
    const stop = engine.subscribe({ afterId: initial.cursor }, event => {
      projection = consoleReducer(projection, { type: 'stream.event', event });
    });
    stop();
    expect(projection.snapshot.routerTimeline).toEqual(engine.getSnapshot().routerTimeline);
    expect(approvals(projection.snapshot.routerTimeline).filter(item => item.threadId === oomId)).toMatchObject([
      { proposal: prior, status: 'rejected', instruction: '仅将内存 Limit 增至 1Gi' },
      { proposal: newOom, status: 'pending' },
    ]);
    expect(approvals(projection.snapshot.routerTimeline).find(item => item.threadId === redisId)).toMatchObject({
      proposal: redis, status: 'approved',
    });
  });

  it('routes a natural-language message to multiple workloads and records it once', async () => {
    vi.useFakeTimers();
    const api = new MockApiClient(new MockSseEngine(10));
    const message = '请检查 Redis 的日志和 order-api 的近期事件。\n刚发布过，请留意时间线。';
    const { threadIds: [redis, order] } = await api.submitRouterTasks({ message });
    const snapshot = await api.getConsoleSnapshot();
    expect(snapshot.routerTimeline?.filter(item => item.kind === 'message' && item.role === 'user'))
      .toMatchObject([{ text: message }]);
    expect(await api.getThread(redis)).toMatchObject({ target: 'redis-store', objective: message, diagnostic: { observation: 'logs' } });
    expect(await api.getThread(order)).toMatchObject({ target: 'order-api', objective: message, diagnostic: { observation: 'events' } });
    await vi.advanceTimersByTimeAsync(200);
  });

  it('uses an active session for a follow-up and asks for context when it is ambiguous', async () => {
    vi.useFakeTimers();
    const api = new MockApiClient(new MockSseEngine(10));
    const { threadIds: [child] } = await api.submitRouterTasks({ message: '继续检查 T-104 的日志' });
    expect(await api.getThread(child)).toMatchObject({
      parentThreadId: 'T-104', target: 'order-api', pendingApproval: null, diagnostic: { observation: 'logs' },
    });
    expect((await api.getThread('T-104')).status).toBe('pending_approval');
    await api.submitRouterTasks({ message: '看看 redis-store 是否就绪' });
    const before = await api.getConsoleSnapshot();
    await expect(api.submitRouterTasks({ message: '请继续检查日志' })).rejects.toThrow('无法确定要跟进的事务');
    expect(await api.getConsoleSnapshot()).toEqual(before);
    await vi.advanceTimersByTimeAsync(200);
  });

  it('supports comprehensive multi-evidence checks, explicit new target switching, and remediation previews', async () => {
    vi.useFakeTimers();
    const api = new MockApiClient(new MockSseEngine(10));
    const { threadIds } = await api.submitRouterTasks({ message: '全面排查 order-api' });
    expect(threadIds).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(200);

    const { threadIds: switched } = await api.submitRouterTasks({ message: '再看看 nginx-gateway 的日志', contextThreadId: threadIds[0] });
    expect(switched).toHaveLength(1);
    expect(await api.getThread(switched[0])).toMatchObject({ target: 'nginx-gateway', diagnostic: { observation: 'logs' } });
    await vi.advanceTimersByTimeAsync(200);

    const { threadIds: [memoryPreview] } = await api.submitRouterTasks({ message: '准备把 order-api 内存调到 1Gi 的方案', contextThreadId: threadIds[0] });
    expect(memoryPreview).toBe(threadIds[0]);
    expect((await api.getThread(memoryPreview)).pendingApproval).toMatchObject({ resolutionType: 'patch_limit', memoryLimit: '1024Mi' });

    const { threadIds: [redisPreview] } = await api.submitRouterTasks({ message: '准备恢复 redis-store 副本的方案' });
    expect((await api.getThread(redisPreview)).pendingApproval).toMatchObject({ resolutionType: 'restore_redis' });
  });
});
