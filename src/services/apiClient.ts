import type { AuthorizationPolicy, AutoReviewStatus, ConsoleSnapshot, DiagnosticTask, LiveBenchmarkMetrics, NotificationWebhookConfig, NotificationWebhookTestResult, NotificationWebhookUpdate, RelayModelOption, RemediationRequest, RouterTaskSubmission, SessionHistory, SpillLogLine, SpillLogPage, Thread } from '../types/domain';
import type { ActionAccepted, ConsoleStreamEvent, StreamOptions } from '../types/stream';
import type { ToolInventory, ToolRun } from '../types/tools';
import type { ConsoleAvailability } from '../types/domain';
import type { PromptOptimizeInput, PromptOptimizeResult } from '../types/model';
import { routerMessageError } from '../types/routerMessage';

export interface PodLogsResponse {
  lines: SpillLogLine[];
  previous?: boolean;
  previousUnavailable?: boolean;
  unavailable?: string;
}

export interface CancelThreadResponse {
  cancelled: boolean;
  threadId: string;
}

class HttpStatusError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'HttpStatusError';
  }
}

export interface SuperAIOpsApi {
  submitRouterTasks(input: RouterTaskSubmission): Promise<{ threadIds: string[] }>;
  createDiagnosticTask(parentThreadId: string, task: DiagnosticTask): Promise<{ threadId: string }>;
  getConsoleSnapshot(): Promise<ConsoleSnapshot>;
  getConsoleAvailability?(): Promise<ConsoleAvailability>;
  getAuthorizationPolicy?(): Promise<AuthorizationPolicy>;
  setAuthorizationPolicy?(policy: AuthorizationPolicy): Promise<AuthorizationPolicy>;
  setActiveRelayModel?(model: string): Promise<{ activeModel: string; models?: RelayModelOption[] }>;
  optimizePrompt?(
    input: PromptOptimizeInput,
    signal?: AbortSignal,
    onDelta?: (delta: string, accumulated: string) => void,
  ): Promise<PromptOptimizeResult>;
  getNotificationWebhook?(): Promise<NotificationWebhookConfig>;
  setNotificationWebhook?(input: NotificationWebhookUpdate): Promise<NotificationWebhookConfig>;
  testNotificationWebhook?(): Promise<NotificationWebhookTestResult>;
  getLiveBenchmark?(): Promise<LiveBenchmarkMetrics>;
  holdApproval?(threadId: string, proposalId: string): Promise<{ accepted: true; requestId: string; autoReviewStatus: AutoReviewStatus }>;
  getThread(threadId: string): Promise<Thread>;
  getSessionHistory(threadId: string): Promise<SessionHistory>;
  getPodLogs(name: string, options?: { previous?: boolean }): Promise<PodLogsResponse>;
  cancelThread?(threadId: string): Promise<CancelThreadResponse>;
  listTools?(): Promise<ToolInventory>;
  runTool?(id: string, target: string): Promise<ToolRun>;
  callRelayMcp?(input: { serverId: string; toolName: string; arguments?: Record<string, unknown>; threadId?: string }): Promise<{
    serverId: string;
    serverName: string;
    toolName: string;
    content: unknown;
    isError?: boolean;
    durationMs: number;
  }>;
  subscribeStream(options: StreamOptions, onEvent: (event: ConsoleStreamEvent) => void): () => void;
  approveAction(threadId: string, proposalId?: string): Promise<ActionAccepted>;
  proposeScale?(threadId: string, replicas: 2 | 3): Promise<{ proposalId: string }>;
  proposeRemediation?(threadId: string, action: RemediationRequest): Promise<{ proposalId: string }>;
  rejectAndReplan(threadId: string, instruction: string, proposalId?: string): Promise<ActionAccepted>;
  getSpillLog(refId: string, cursor?: string): Promise<SpillLogPage>;
}

// The backend sends JSON envelopes as SSE data and repeats the envelope id in the SSE id field.
export class RestApiClient implements SuperAIOpsApi {
  constructor(private readonly baseUrl: string) {}

  private url(path: string) {
    return this.baseUrl.replace(/\/$/, '') + path;
  }

  private async request<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
    const response = await fetch(this.url(path), body ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    } : signal ? { signal } : undefined);
    if (!response.ok) {
      const detail = path === '/router/tasks' && [409, 422, 503].includes(response.status)
        ? routerMessageError(await response.json().catch(() => undefined))
        : undefined;
      throw new HttpStatusError(response.status, detail ?? `请求失败（${response.status}）`);
    }
    return response.json() as Promise<T>;
  }

  getConsoleSnapshot() { return this.request<ConsoleSnapshot>('/console/snapshot'); }
  getConsoleAvailability() { return this.request<ConsoleAvailability>('/console/availability'); }
  getAuthorizationPolicy() { return this.request<AuthorizationPolicy>('/policy/authorization'); }
  setAuthorizationPolicy(policy: AuthorizationPolicy) {
    return this.request<AuthorizationPolicy>('/policy/authorization', policy);
  }
  setActiveRelayModel(model: string) {
    return this.request<{ activeModel: string; models?: RelayModelOption[] }>('/relay/active-model', { model });
  }
  async optimizePrompt(
    input: PromptOptimizeInput,
    signal?: AbortSignal,
    onDelta?: (delta: string, accumulated: string) => void,
  ): Promise<PromptOptimizeResult> {
    if (!onDelta) {
      return this.request<PromptOptimizeResult>('/relay/optimize-prompt', input, signal);
    }
    const response = await fetch(this.url('/relay/optimize-prompt'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, stream: true }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw new HttpStatusError(response.status, `请求失败（${response.status}）`);
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream') || !response.body) {
      const json = await response.json() as PromptOptimizeResult;
      if (json.text) onDelta(json.text, json.text);
      return json;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';
    let finalResult: PromptOptimizeResult | undefined;
    let streamCompleted = false;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const raw = trimmed.slice(5).trim();
      if (!raw || raw === '[DONE]') return;
      const parsed = JSON.parse(raw) as {
        type?: 'delta' | 'done' | 'error';
        delta?: string;
        accumulated?: string;
        result?: PromptOptimizeResult;
        error?: string;
      };
      if (parsed.type === 'delta' && typeof parsed.delta === 'string') {
        accumulated = typeof parsed.accumulated === 'string' ? parsed.accumulated : accumulated + parsed.delta;
        onDelta(parsed.delta, accumulated);
      } else if (parsed.type === 'done' && parsed.result) {
        finalResult = parsed.result;
      } else if (parsed.type === 'error') {
        throw new Error(parsed.error || '提示词优化失败。');
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          streamCompleted = true;
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          handleLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer) handleLine(buffer);
    } finally {
      if (!streamCompleted) {
        await reader.cancel().catch(() => undefined);
      }
      reader.releaseLock();
    }

    if (finalResult) return finalResult;
    if (accumulated.trim()) {
      return { text: accumulated.trim(), model: input.model || 'deepseek-flash', latencyMs: 0 };
    }
    throw new Error('模型未返回有效的优化结果。');
  }
  getNotificationWebhook() { return this.request<NotificationWebhookConfig>('/notifications/webhook'); }
  setNotificationWebhook(input: NotificationWebhookUpdate) {
    return this.request<NotificationWebhookConfig>('/notifications/webhook', input);
  }
  testNotificationWebhook() {
    return this.request<NotificationWebhookTestResult>('/notifications/webhook/test', {});
  }
  getLiveBenchmark() { return this.request<LiveBenchmarkMetrics>('/benchmark/live'); }
  holdApproval(id: string, proposalId: string) {
    return this.request<{ accepted: true; requestId: string; autoReviewStatus: AutoReviewStatus }>(
      '/threads/' + encodeURIComponent(id) + '/hold-approval',
      { proposalId },
    );
  }
  submitRouterTasks(input: RouterTaskSubmission) {
    return this.request<{ threadIds: string[] }>('/router/tasks', input);
  }
  createDiagnosticTask(id: string, task: DiagnosticTask) {
    return this.request<{ threadId: string }>('/threads/' + encodeURIComponent(id) + '/children', task);
  }
  getThread(id: string) { return this.request<Thread>('/threads/' + encodeURIComponent(id)); }
  getSessionHistory(id: string) { return this.request<SessionHistory>('/sessions/' + encodeURIComponent(id)); }
  getPodLogs(name: string, options?: { previous?: boolean }) {
    return this.request<PodLogsResponse>(
      '/pods/' + encodeURIComponent(name) + (options?.previous ? '/logs?previous=true' : '/logs'),
    );
  }
  cancelThread(id: string) {
    return this.request<CancelThreadResponse>('/threads/' + encodeURIComponent(id) + '/cancel', {});
  }
  listTools() { return this.request<ToolInventory>('/tools'); }
  runTool(id: string, target: string) {
    return this.request<ToolRun>('/tools/' + encodeURIComponent(id) + '/run', { target });
  }
  callRelayMcp(input: { serverId: string; toolName: string; arguments?: Record<string, unknown>; threadId?: string }) {
    return this.request<{
      serverId: string;
      serverName: string;
      toolName: string;
      content: unknown;
      isError?: boolean;
      durationMs: number;
    }>('/relay/mcp/call', {
      serverId: input.serverId,
      toolName: input.toolName,
      arguments: input.arguments ?? {},
      ...(input.threadId ? { threadId: input.threadId } : {}),
    });
  }
  approveAction(id: string, proposalId?: string) {
    return this.request<ActionAccepted>('/threads/' + encodeURIComponent(id) + '/approve', { proposalId });
  }
  proposeScale(id: string, replicas: 2 | 3) {
    return this.request<{ proposalId: string }>('/threads/' + encodeURIComponent(id) + '/scale-proposals', { replicas });
  }
  proposeRemediation(id: string, action: RemediationRequest) {
    return this.request<{ proposalId: string }>('/threads/' + encodeURIComponent(id) + '/remediation-proposals', action);
  }
  rejectAndReplan(id: string, instruction: string, proposalId?: string) {
    return this.request<ActionAccepted>('/threads/' + encodeURIComponent(id) + '/reject', { instruction, proposalId });
  }
  getSpillLog(refId: string, cursor?: string) {
    const path = '/spill/' + encodeURIComponent(refId);
    return this.request<SpillLogPage>(cursor ? path + '?' + new URLSearchParams({ cursor }) : path);
  }

  subscribeStream(options: StreamOptions, onEvent: (event: ConsoleStreamEvent) => void) {
    const query = new URLSearchParams();
    if (options.threadId) query.set('thread_id', options.threadId);
    if (options.afterId) query.set('after', options.afterId);
    const streamUrl = this.url('/events/stream?' + query);
    let closed = false;
    let disposed = false;
    let probeController: AbortController | undefined;
    options.onStatus?.('connecting');
    const source = new EventSource(streamUrl);
    const closeSource = () => {
      disposed = true;
      probeController?.abort();
      probeController = undefined;
      if (closed) return;
      closed = true;
      source.close();
    };
    source.onopen = () => {
      if (!closed) options.onStatus?.('connected');
    };
    source.onerror = (event) => {
      if (closed) return;
      const status = (event as { status?: number } | undefined)?.status;
      if (status === 401 || status === 403) {
        closeSource();
        options.onAuthExpired?.();
        return;
      }
      if (status === 409) {
        closeSource();
        options.onResync?.();
        return;
      }
      if (source.readyState === EventSource.CLOSED) {
        source.close();
        closed = true;
        const controller = new AbortController();
        probeController = controller;
        void fetch(streamUrl, {
          method: 'GET',
          headers: { Accept: 'text/event-stream' },
          signal: controller.signal,
        }).then(response => {
          void response.body?.cancel().catch(() => undefined);
          if (disposed || controller.signal.aborted) return;
          if (response.status === 401 || response.status === 403) {
            options.onAuthExpired?.();
          } else if (response.status === 409) {
            options.onResync?.();
          } else {
            options.onStatus?.('disconnected');
          }
        }, () => {
          if (!disposed && !controller.signal.aborted) options.onStatus?.('disconnected');
        });
        return;
      }
      options.onStatus?.('connecting');
    };
    source.onmessage = ({ data }) => {
      if (closed) return;
      try {
        const event = JSON.parse(data) as ConsoleStreamEvent;
        if (event?.id && event.type && event.timestamp && event.payload) onEvent(event);
      } catch {
        closeSource();
        options.onStatus?.('disconnected');
      }
    };
    return closeSource;
  }
}

