import type { ControlPlaneConfig, ControlPlaneStreamOptions } from '../src/types/controlPlane';
import type { ConsoleStreamEvent } from '../src/types/stream';
import { ROUTER_MESSAGE_LIMIT } from '../src/types/routerMessage';

const loopbackHosts = new Set(['127.0.0.1', '[::1]']);
const thinkingLevels = new Set(['none', 'low', 'mid', 'high', 'max', 'ultra']);
const eventTypes = new Set([
  'router.item', 'thread.updated', 'agent.updated', 'trace.step', 'trace.delta', 'approval.required',
  'pod.updated', 'pod.log', 'k8s.event', 'metrics.sample', 'fast_path.suppressed',
  'audit.appended', 'watchdog.updated', 'policy.updated', 'stream.completed',
]);

export function isLoopback(address: string) {
  return loopbackHosts.has(new URL(address).hostname);
}

export function endpoint(value: string, allowLoopback = false, allowSearch = false): URL {
  const url = new URL(value);
  if (url.username || url.password || (!allowSearch && url.search) || url.hash ||
      (url.protocol !== 'https:' && !(allowLoopback && url.protocol === 'http:' && isLoopback(value)))) {
    throw new Error('控制面和身份服务需要 HTTPS。本机开发可使用回环 HTTP。');
  }
  return url;
}

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('请求参数无效。');
  }
  return value as Record<string, unknown>;
}

export function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0')) {
    throw new Error('请求参数无效。');
  }
  return value.trim();
}

export function identifier(value: unknown): string {
  const id = text(value, 160);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('对象标识无效。');
  return id;
}

function resourceName(value: unknown): string {
  const name = text(value, 253);
  if (!name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('Kubernetes 资源名称无效。');
  }
  return name;
}

export function parseConfig(input: unknown): ControlPlaneConfig {
  const value = record(input);
  const api = endpoint(text(value.apiUrl, 512), true);
  const root = api.pathname.replace(/\/+$/, '');
  if (!root.endsWith('/api/v1') && root) throw new Error('请输入控制面根地址或 /api/v1 地址。');
  api.pathname = root || '/api/v1';

  const local = isLoopback(api.href);
  if (local && value.issuer === '' && value.clientId === '') {
    return { apiUrl: api.href, issuer: '', clientId: '' };
  }
  const issuer = endpoint(text(value.issuer, 512), local);
  const clientId = text(value.clientId, 160);
  return { apiUrl: api.href, issuer: issuer.href.replace(/\/$/, ''), clientId };
}

export function requestSpec(operation: unknown, input: unknown): { path: string; body?: object } {
  if (operation === 'getConsoleSnapshot') return { path: '/console/snapshot' };
  if (operation === 'getConsoleAvailability') return { path: '/console/availability' };
  if (operation === 'getAuthorizationPolicy') return { path: '/policy/authorization' };
  if (operation === 'getNotificationWebhook') return { path: '/notifications/webhook' };
  if (operation === 'testNotificationWebhook') return { path: '/notifications/webhook/test', body: {} };
  if (operation === 'getLiveBenchmark') return { path: '/benchmark/live' };
  if (operation === 'listTools') return { path: '/tools' };
  if (operation === 'setActiveRelayModel') {
    const value = record(input);
    const model = text(value.model, 128);
    if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(model)) throw new Error('模型名称无效。');
    return { path: '/relay/active-model', body: { model } };
  }
  if (operation === 'optimizePrompt') {
    const value = record(input);
    const systemPrompt = text(value.systemPrompt, 64_000);
    const userInput = text(value.userInput, 16_000);
    let model: string | undefined;
    if (value.model !== undefined && value.model !== null && value.model !== '') {
      const cleanModel = text(value.model, 128);
      if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(cleanModel)) throw new Error('模型名称无效。');
      model = cleanModel;
    }
    const effortValues = new Set(['off', 'inherit', 'low', 'high', 'max']);
    const reasoningEffort = typeof value.reasoningEffort === 'string' && effortValues.has(value.reasoningEffort)
      ? value.reasoningEffort
      : 'off';
    const maxOutputTokens = typeof value.maxOutputTokens === 'number' && Number.isInteger(value.maxOutputTokens)
      ? Math.min(8192, Math.max(64, value.maxOutputTokens))
      : 2048;
    const timeoutMs = typeof value.timeoutMs === 'number' && Number.isInteger(value.timeoutMs)
      ? Math.min(180_000, Math.max(3000, value.timeoutMs))
      : 30_000;
    return {
      path: '/relay/optimize-prompt',
      body: {
        systemPrompt,
        userInput,
        ...(model ? { model } : {}),
        reasoningEffort,
        maxOutputTokens,
        timeoutMs,
      },
    };
  }
  const value = record(input);
  if (operation === 'setNotificationWebhook') {
    const enabled = value.enabled !== false;
    const clearUrl = value.clearUrl === true;
    const rawUrl = typeof value.url === 'string' ? value.url.trim() : undefined;
    if (rawUrl) endpoint(rawUrl, true, true);
    const validEvents = new Set(['pending_proposal', 'auto_approved', 'auto_rejected_fallback', 'execution_completed']);
    const events = Array.isArray(value.events)
      ? value.events.filter((item): item is string => typeof item === 'string' && validEvents.has(item))
      : ['pending_proposal', 'auto_approved', 'auto_rejected_fallback', 'execution_completed'];
    return {
      path: '/notifications/webhook',
      body: { enabled, ...(rawUrl ? { url: rawUrl } : {}), events, clearUrl },
    };
  }
  if (operation === 'setAuthorizationPolicy') {
    const mode = value.mode;
    if (mode !== 'manual' && mode !== 'timeout_auto' && mode !== 'full_auto') {
      throw new Error('审批权限模式无效。');
    }
    const timeoutSeconds = value.timeoutSeconds;
    if (typeof timeoutSeconds !== 'number' || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 15 || timeoutSeconds > 3600) {
      throw new Error('无人应答超时需为 15 至 3600 秒的整数。');
    }
    return { path: '/policy/authorization', body: { mode, timeoutSeconds } };
  }
  if (operation === 'runTool') {
    const id = identifier(value.id);
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(id)) throw new Error('工具编号无效。');
    return { path: '/tools/' + id + '/run', body: { target: resourceName(value.target) } };
  }
  if (operation === 'callRelayMcp') {
    const serverId = identifier(value.serverId);
    const toolName = text(value.toolName, 128);
    if (!/^[a-zA-Z0-9_.:/-]{1,128}$/.test(toolName)) throw new Error('MCP 工具名称无效。');
    const args = value.arguments && typeof value.arguments === 'object' && !Array.isArray(value.arguments)
      ? value.arguments
      : {};
    const threadId = value.threadId == null ? undefined : identifier(value.threadId);
    return {
      path: '/relay/mcp/call',
      body: { serverId, toolName, arguments: args, ...(threadId ? { threadId } : {}) },
    };
  }
  if (operation === 'submitRouterTasks') {
    if ('message' in value) {
      if ('objectives' in value || 'threadId' in value) throw new Error('请求参数无效。');
      const contextThreadId = value.contextThreadId == null ? undefined : identifier(value.contextThreadId);
      let thinkingLevel: string | undefined;
      if (value.thinkingLevel !== undefined && value.thinkingLevel !== null) {
        if (typeof value.thinkingLevel !== 'string' || !thinkingLevels.has(value.thinkingLevel)) {
          throw new Error('思考强度无效。');
        }
        thinkingLevel = value.thinkingLevel;
      }
      let model: string | undefined;
      if (value.model !== undefined && value.model !== null && value.model !== '') {
        const cleanModel = text(value.model, 128);
        if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(cleanModel)) throw new Error('模型名称无效。');
        model = cleanModel;
      }
      let attachments: Array<{ name: string; kind: 'text' | 'image'; mimeType?: string; size: number; content: string }> | undefined;
      if (value.attachments !== undefined && value.attachments !== null) {
        if (!Array.isArray(value.attachments) || value.attachments.length > 4) {
          throw new Error('每次最多可附带 4 个文件。');
        }
        if (value.attachments.length > 0) {
          let totalContentChars = 0;
          attachments = value.attachments.map(rawItem => {
            const item = record(rawItem);
            const name = text(item.name, 120);
            if (/[\r\n]/.test(name)) throw new Error('附件文件名无效。');
            if (item.kind !== 'text' && item.kind !== 'image') throw new Error('附件类型无效。');
            const size = item.size;
            if (typeof size !== 'number' || !Number.isInteger(size) || size < 0 || size > 10 * 1024 * 1024) {
              throw new Error('附件大小无效。');
            }
            if (typeof item.content !== 'string' || item.content.length > 8000 || item.content.includes('\0')) {
              throw new Error('附件内容超出限制或包含非法字符。');
            }
            totalContentChars += item.content.length;
            if (totalContentChars > 24_000) throw new Error('附件总内容过大。');
            const mimeType = item.mimeType == null || item.mimeType === '' ? undefined : text(item.mimeType, 80);
            return {
              name,
              kind: item.kind,
              size,
              content: item.content,
              ...(mimeType ? { mimeType } : {}),
            };
          });
        }
      }
      return { path: '/router/tasks', body: {
        message: text(value.message, ROUTER_MESSAGE_LIMIT),
        ...(contextThreadId && { contextThreadId }),
        ...(thinkingLevel && { thinkingLevel }),
        ...(model && { model }),
        ...(attachments && { attachments }),
      } };
    }
    if ('contextThreadId' in value || 'thinkingLevel' in value || 'model' in value || 'attachments' in value) throw new Error('请求参数无效。');
    const objectives = value.objectives;
    if (!Array.isArray(objectives) || !objectives.length || objectives.length > 8) throw new Error('每批支持 1 至 8 项事务。');
    const threadId = value.threadId == null ? undefined : identifier(value.threadId);
    return { path: '/router/tasks', body: { objectives: objectives.map(item => text(item, 500)), threadId } };
  }
  if (operation === 'getSpillLog') {
    const query = value.cursor == null ? '' : '?' + new URLSearchParams({ cursor: identifier(value.cursor) });
    return { path: '/spill/' + identifier(value.refId) + query };
  }
  if (operation === 'getThread') return { path: '/threads/' + identifier(value.threadId) };
  if (operation === 'getSessionHistory') {
    const id = identifier(value.threadId);
    if (!/^T-(?:[a-f\d]{32}|\d{1,10})$/.test(id)) throw new Error('会话 ID 格式无效。');
    return { path: '/sessions/' + id };
  }
  if (operation === 'getPodLogs') {
    const name = resourceName(value.name);
    return { path: value.previous === true ? '/pods/' + name + '/logs?previous=true' : '/pods/' + name + '/logs' };
  }
  if (operation === 'cancelThread') {
    return { path: '/threads/' + identifier(value.threadId) + '/cancel', body: {} };
  }
  if (operation === 'proposeScale') {
    if (value.replicas !== 2 && value.replicas !== 3) throw new Error('扩容目标仅支持 2 或 3 个副本。');
    return { path: '/threads/' + identifier(value.threadId) + '/scale-proposals', body: { replicas: value.replicas } };
  }
  if (operation === 'proposeRemediation') {
    const path = '/threads/' + identifier(value.threadId) + '/remediation-proposals';
    const { kind, memoryMiB } = record(value.action);
    if (kind === 'rollback_image' || kind === 'recover_redis') return { path, body: { kind } };
    if (kind === 'increase_memory_limit' && typeof memoryMiB === 'number' &&
      Number.isInteger(memoryMiB) && memoryMiB >= 128 && memoryMiB <= 2048) {
      return { path, body: { kind, memoryMiB } };
    }
    throw new Error('请选择受支持的修复操作与内存上限。');
  }
  if (operation === 'approveAction' || operation === 'rejectAndReplan') {
    if (typeof value.proposalId !== 'string' || !/^proposal-[a-f0-9]{32}$/.test(value.proposalId)) {
      throw new Error('审批需要准确的提案编号。');
    }
    const reject = operation === 'rejectAndReplan';
    return { path: '/threads/' + identifier(value.threadId) + (reject ? '/reject' : '/approve'),
      body: { proposalId: value.proposalId, ...(reject && { instruction: text(value.instruction, 2000) }) } };
  }
  if (operation === 'holdApproval') {
    if (typeof value.proposalId !== 'string' || !/^proposal-[a-f0-9]{32}$/.test(value.proposalId)) {
      throw new Error('锁定人工审核需要准确的提案编号。');
    }
    return {
      path: '/threads/' + identifier(value.threadId) + '/hold-approval',
      body: { proposalId: value.proposalId },
    };
  }
  if (operation === 'createDiagnosticTask') {
    const task = record(value.task);
    const observation = task.observation;
    if (typeof observation !== 'string' || !['readiness', 'events', 'logs', 'rollout', 'endpoints', 'metrics'].includes(observation)) {
      throw new Error('观测类型无效。');
    }
    return {
      path: '/threads/' + identifier(value.threadId) + '/children',
      body: { objective: text(task.objective, 500), target: resourceName(task.target), observation },
    };
  }
  throw new Error('此控制面接口不可用。');
}

export function streamOptions(input: unknown): ControlPlaneStreamOptions {
  const options = record(input);
  return {
    threadId: options.threadId == null ? undefined : identifier(options.threadId),
    afterId: options.afterId == null ? undefined : identifier(options.afterId),
  };
}

export function readEvent(block: string): ConsoleStreamEvent | null {
  const lines = block.split(/\r?\n/);
  const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, ''));
  if (!data.length) return null;
  const raw = record(JSON.parse(data.join('\n')));
  const id = identifier(raw.id);
  const streamId = lines.find(line => line.startsWith('id:'))?.slice(3).trim();
  if (streamId !== id || typeof raw.timestamp !== 'string' || typeof raw.type !== 'string' ||
      !eventTypes.has(raw.type) || typeof raw.payload !== 'object' || raw.payload === null) {
    throw new Error('事件格式无效。');
  }
  return raw as unknown as ConsoleStreamEvent;
}
