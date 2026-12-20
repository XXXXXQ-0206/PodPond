import { describe, expect, it } from 'vitest';
import { parseConfig, readEvent, requestSpec } from './control-plane-protocol';

describe('control plane protocol', () => {
  it('requires HTTPS outside the loopback development mode', () => {
    expect(parseConfig({ apiUrl: 'http://127.0.0.1:8000', issuer: '', clientId: '' })).toEqual({
      apiUrl: 'http://127.0.0.1:8000/api/v1', issuer: '', clientId: '',
    });
    expect(() => parseConfig({ apiUrl: 'http://192.168.1.4:8000', issuer: '', clientId: '' })).toThrow();
    expect(() => parseConfig({ apiUrl: 'https://operator:secret@podpond.internal', issuer: '', clientId: '' })).toThrow();
    expect(() => parseConfig({ apiUrl: 'https://podpond.internal', issuer: '', clientId: '' })).toThrow();
  });

  it('maps known operations and rejects unscoped actions and untrusted path inputs', () => {
    expect(requestSpec('getConsoleAvailability', undefined)).toEqual({ path: '/console/availability' });
    expect(requestSpec('getThread', { threadId: 'T-123' })).toEqual({ path: '/threads/T-123' });
    expect(requestSpec('getSpillLog', { refId: 'spill-123', cursor: '24' })).toEqual({ path: '/spill/spill-123?cursor=24' });
    expect(requestSpec('getPodLogs', { name: 'app-0.example' })).toEqual({ path: '/pods/app-0.example/logs' });
    expect(requestSpec('getPodLogs', { name: 'app-0.example', previous: true })).toEqual({ path: '/pods/app-0.example/logs?previous=true' });
    expect(requestSpec('cancelThread', { threadId: 'T-123' })).toEqual({ path: '/threads/T-123/cancel', body: {} });
    expect(() => requestSpec('getPodLogs', { name: '../cluster' })).toThrow();
    expect(() => requestSpec('getThread', { threadId: '../../health/live' })).toThrow();
    expect(() => requestSpec('approveAction', { threadId: 'T-123' })).toThrow('提案编号');
    expect(requestSpec('approveAction', { threadId: 'T-123', proposalId: 'proposal-' + 'a'.repeat(32) }).body)
      .toEqual({ proposalId: 'proposal-' + 'a'.repeat(32) });
    expect(requestSpec('holdApproval', { threadId: 'T-123', proposalId: 'proposal-' + 'b'.repeat(32) }))
      .toEqual({ path: '/threads/T-123/hold-approval', body: { proposalId: 'proposal-' + 'b'.repeat(32) } });
    expect(requestSpec('getAuthorizationPolicy', undefined)).toEqual({ path: '/policy/authorization' });
    expect(requestSpec('setAuthorizationPolicy', { mode: 'timeout_auto', timeoutSeconds: 45 }))
      .toEqual({ path: '/policy/authorization', body: { mode: 'timeout_auto', timeoutSeconds: 45 } });
    expect(() => requestSpec('setAuthorizationPolicy', { mode: 'invalid', timeoutSeconds: 45 })).toThrow();
    expect(() => requestSpec('setAuthorizationPolicy', { mode: 'full_auto', timeoutSeconds: 5 })).toThrow();
    expect(() => requestSpec('proposeScale', { threadId: 'T-123', replicas: 4 })).toThrow();
    expect(requestSpec('proposeRemediation', { threadId: 'T-123', action: { kind: 'increase_memory_limit', memoryMiB: 1024 } }))
      .toEqual({ path: '/threads/T-123/remediation-proposals', body: { kind: 'increase_memory_limit', memoryMiB: 1024 } });
    expect(() => requestSpec('proposeRemediation', { threadId: 'T-123', action: { kind: 'increase_memory_limit', memoryMiB: 2049 } })).toThrow();
    expect(() => requestSpec('https://arbitrary.internal', {})).toThrow('不可用');
    expect(() => requestSpec('createDiagnosticTask', { threadId: 'T-123', task: { observation: 'exec' } })).toThrow();
    expect(requestSpec('setActiveRelayModel', { model: 'deepseek-pro' })).toEqual({ path: '/relay/active-model', body: { model: 'deepseek-pro' } });
    expect(() => requestSpec('setActiveRelayModel', { model: 'bad model with space' })).toThrow();
    expect(requestSpec('optimizePrompt', {
      systemPrompt: 'sys',
      userInput: '{"user_input":"check"}',
      model: 'deepseek-pro',
      reasoningEffort: 'off',
      maxOutputTokens: 2048,
      timeoutMs: 30000,
    })).toEqual({
      path: '/relay/optimize-prompt',
      body: {
        systemPrompt: 'sys',
        userInput: '{"user_input":"check"}',
        model: 'deepseek-pro',
        reasoningEffort: 'off',
        maxOutputTokens: 2048,
        timeoutMs: 30000,
      },
    });
  });

  it('accepts a matching SSE envelope and treats heartbeats as comments', () => {
    const event = { id: '37', type: 'pod.updated', timestamp: '2026-11-24T00:00:00Z', payload: [] };
    expect(readEvent('id: 37\r\ndata: ' + JSON.stringify(event))).toEqual(event);
    const policyEvent = {
      id: '38',
      type: 'policy.updated',
      timestamp: '2026-11-24T00:00:00Z',
      payload: { mode: 'full_auto', timeoutSeconds: 60 },
    };
    expect(readEvent('id: 38\ndata: ' + JSON.stringify(policyEvent))).toEqual(policyEvent);
    expect(readEvent(': heartbeat')).toBeNull();
    expect(() => readEvent('id: 38\ndata: ' + JSON.stringify(event))).toThrow();
    expect(() => readEvent('id: 37\ndata: ' + JSON.stringify({ ...event, type: 'unknown' }))).toThrow();
  });

  it('passes an unstructured Router message to the control plane intact', () => {
    const message = '看看 redis-store 的日志，接着核对 order-api 的事件。\n顺便说明刚刚发布的影响。';
    expect(requestSpec('submitRouterTasks', { message })).toEqual({ path: '/router/tasks', body: { message } });
    expect(requestSpec('submitRouterTasks', {
      message,
      thinkingLevel: 'ultra',
      model: 'deepseek-v4.1',
      attachments: [{ name: 'pod.yaml', kind: 'text', mimeType: 'application/yaml', size: 42, content: 'kind: Pod' }],
    })).toEqual({
      path: '/router/tasks',
      body: {
        message,
        thinkingLevel: 'ultra',
        model: 'deepseek-v4.1',
        attachments: [{ name: 'pod.yaml', kind: 'text', mimeType: 'application/yaml', size: 42, content: 'kind: Pod' }],
      },
    });
    expect(requestSpec('submitRouterTasks', { objectives: ['检查日志'], threadId: 'T-123' }).body)
      .toEqual({ objectives: ['检查日志'], threadId: 'T-123' });
    expect(() => requestSpec('submitRouterTasks', { message, threadId: 'T-123' })).toThrow();
    expect(() => requestSpec('submitRouterTasks', { message, thinkingLevel: 'extreme' })).toThrow();
    expect(() => requestSpec('submitRouterTasks', { message: '字'.repeat(2001) })).toThrow();
  });

  it('allows query parameters in notification webhook URLs while rejecting credentials and fragments', () => {
    const dingTalk = 'https://oapi.dingtalk.com/robot/send?access_token=abc123&timestamp=1700000000';
    const weCom = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=def456';
    expect(requestSpec('setNotificationWebhook', {
      url: dingTalk, enabled: true, events: ['pending_proposal'],
    })).toEqual({
      path: '/notifications/webhook',
      body: { url: dingTalk, enabled: true, events: ['pending_proposal'], clearUrl: false },
    });
    expect(requestSpec('setNotificationWebhook', {
      url: weCom, enabled: true, events: ['pending_proposal', 'execution_completed'],
    })).toEqual({
      path: '/notifications/webhook',
      body: { url: weCom, enabled: true, events: ['pending_proposal', 'execution_completed'], clearUrl: false },
    });
    expect(() => requestSpec('setNotificationWebhook', {
      url: 'https://oapi.dingtalk.com/robot/send?access_token=abc#frag', enabled: true, events: ['pending_proposal'],
    })).toThrow();
    expect(() => requestSpec('setNotificationWebhook', {
      url: 'https://user:pass@oapi.dingtalk.com/robot/send?access_token=abc', enabled: true, events: ['pending_proposal'],
    })).toThrow();
  });
});
