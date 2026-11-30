import { describe, expect, it } from 'vitest';
import { initialSnapshot } from '../services/mockData';
import { assignedWorkerName, createWorkerNames, displayNamespace, displayTimestamp, groupDisplayStatus, groupIncidents, incidentOption, incidentResource,
  hideSessionIds, incidentSearchText, incidentTitle, podDisplayName, sanitizeDisplayText, sessionLookupIntent, threadDisplayStatus, userFacingText } from './presentation';

const seed = initialSnapshot.threads[0]!;

describe('incident presentation', () => {
  it('uses meaningful titles and matches either the business label or original identifier', () => {
    const thread = { ...seed, id: 'T-0123456789abcdef0123456789abcdef',
      alertName: 'DemoOrderApiHighTraffic', createdAt: '2026-11-25T03:13:27.118Z' };

    expect(incidentTitle(thread)).toBe('请求量异常升高');
    expect(incidentOption(thread)).toContain('order-api · 请求量异常升高');
    expect(incidentOption(thread)).not.toContain(thread.id);
    expect(incidentSearchText(thread)).toContain(thread.id.toLowerCase());
    expect(incidentSearchText(thread)).toContain(thread.alertName.toLowerCase());
    expect(incidentSearchText(thread)).toContain('请求量异常升高');
    expect(displayTimestamp(thread.createdAt)).not.toContain('T');
    expect(displayNamespace('demo-app')).toBe('orders-prod');
    expect(incidentResource({ ...thread, target: thread.namespace })).toBe('orders-prod');
    expect(incidentResource(thread)).toBe('orders-prod/order-api');
  });

  it('distinguishes assigned workers and identifies unassigned tasks', () => {
    const waiting = { ...seed, status: 'queued' as const, id: 'T-abcdef', workerId: 'Observer-abcdef' };
    const first = { ...seed, id: 'T-live-1', workerId: 'Norma-be75e67a' };
    const second = { ...seed, id: 'T-live-2', workerId: 'Norma-05809de8' };
    const names = createWorkerNames([second, waiting, first]);

    expect(assignedWorkerName(waiting, names)).toBe('等待诊断助手');
    expect(assignedWorkerName(first, names)).toBe('诊断助手');
    expect(assignedWorkerName(second, names)).toBe('诊断助手');
  });

  it('turns stored validation prose and generated resource names into operator labels', () => {
    const objective = 'PodPondLocalInstalled-477d4125 Inspect order-api readiness in demo-app. Summarize observed readiness only.';
    expect(incidentTitle({ ...seed, objective, alertName: objective })).toBe('检查服务就绪状态');
    expect(userFacingText('namespace demo-app 下 order-api')).toBe('namespace orders-prod 下 order-api');
    expect(sanitizeDisplayText('kubectl -n demo-app get pod')).toBe('kubectl -n orders-prod get pod');
    expect(userFacingText('Pod order-api-5bbcb54dc9-t7lxf 就绪')).toBe('order-api 实例 就绪');
    expect(podDisplayName({ name: 'order-api-5bbcb54dc9-t7lxf', deployment: 'order-api' })).toBe('order-api 实例');
  });

  it('titles Router checks by observation while keeping the original markdown searchable', () => {
    const objective = '## 本轮检查\n\n- 核对 `order-api`';
    const thread = { ...seed, objective, alertName: objective, routerTurnThreadId: seed.id,
      diagnostic: { objective, target: 'order-api', observation: 'logs' as const } };
    expect(incidentTitle(thread)).toBe('检查容器日志');
    expect(incidentSearchText(thread)).toContain('本轮检查');
  });

  it('keeps session identifiers usable for retrieval without displaying them in prose', () => {
    const id = 'T-38dbde2dc82a4710aa58be2c447c23f2';
    expect(sessionLookupIntent('回看 ' + id)).toBe(id);
    expect(sessionLookupIntent('T-104')).toBe('T-104');
    expect(sessionLookupIntent('继续查看 ' + id + ' 的日志')).toBeUndefined();
    expect(sessionLookupIntent('给会话 ' + id + ' 补充检查日志')).toBeUndefined();
    expect(sessionLookupIntent('回看 T-104 和 T-103')).toBeUndefined();
    expect(hideSessionIds('开启 ' + id + ' 和 T-104')).toBe('开启 该会话 和 该会话');
    expect(userFacingText('计划涉及 ' + id)).not.toContain(id);
  });

  it('keeps an incident in the approval queue when a linked replan is awaiting approval', () => {
    const root = { ...seed, status: 'resolved' as const };
    const child = { ...seed, id: 'T-replan', parentThreadId: root.id, status: 'running' as const };
    const proposal = { ...seed, id: 'T-proposal', parentThreadId: child.id, status: 'pending_approval' as const };
    const [incident] = groupIncidents([proposal, root, child]);

    expect(incident).toEqual({ root, tasks: [root, child, proposal], status: 'pending_approval' });
    expect(root.status).toBe('resolved');
  });

  it('distinguishes a diagnosis failure, confirmed health and work waiting to run', () => {
    const queued = { ...seed, status: 'queued' as const };
    const availability = { cluster: 'ready', modelRelay: 'offline' } as const;
    expect(threadDisplayStatus(queued, availability)).toBe('waiting_for_relay');
    expect(threadDisplayStatus({ ...queued, retryAt: '2026-11-25T12:00:01Z' }, availability)).toBe('retrying');
    expect(threadDisplayStatus({ ...queued, status: 'running', taskState: 'verifying' })).toBe('verifying');

    const failed = { ...seed, status: 'resolved' as const, postMortem: '## 诊断中止\n\n诊断已熔断。' };
    const verified = { ...seed, status: 'resolved' as const, outcome: 'health_verified' as const };
    expect(threadDisplayStatus(failed)).toBe('diagnosis_failed');
    expect(threadDisplayStatus(verified)).toBe('health_verified');
    expect(groupDisplayStatus('resolved', [verified, failed])).toBe('diagnosis_failed');
  });
});
