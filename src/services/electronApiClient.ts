import type { ControlPlaneBridge, ControlPlaneOperation } from '../types/controlPlane';
import type {
  AuthorizationPolicy, AutoReviewStatus, ConsoleAvailability, ConsoleSnapshot, DiagnosticTask,
  LiveBenchmarkMetrics, NotificationWebhookConfig, NotificationWebhookTestResult, NotificationWebhookUpdate,
  RelayModelOption, RemediationRequest, RouterTaskSubmission, SessionHistory, SpillLogPage, Thread,
} from '../types/domain';
import type { PromptOptimizeInput, PromptOptimizeResult } from '../types/model';
import type { ActionAccepted, ConsoleStreamEvent, StreamOptions } from '../types/stream';
import type { ToolInventory, ToolRun } from '../types/tools';
import type { CancelThreadResponse, PodLogsResponse, SuperAIOpsApi } from './apiClient';

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('已取消提示词优化。', 'AbortError');
  }
  const error = new Error('已取消提示词优化。');
  error.name = 'AbortError';
  return error;
}

export class ElectronApiClient implements SuperAIOpsApi {
  constructor(private readonly bridge: ControlPlaneBridge) {}

  private call<T>(operation: ControlPlaneOperation, input?: unknown): Promise<T> {
    return this.bridge.request(operation, input) as Promise<T>;
  }

  getConsoleSnapshot() { return this.call<ConsoleSnapshot>('getConsoleSnapshot'); }
  getConsoleAvailability() { return this.call<ConsoleAvailability>('getConsoleAvailability'); }
  getAuthorizationPolicy() { return this.call<AuthorizationPolicy>('getAuthorizationPolicy'); }
  setAuthorizationPolicy(policy: AuthorizationPolicy) { return this.call<AuthorizationPolicy>('setAuthorizationPolicy', policy); }
  setActiveRelayModel(model: string) {
    return this.call<{ activeModel: string; models?: RelayModelOption[] }>('setActiveRelayModel', { model });
  }

  async optimizePrompt(
    input: PromptOptimizeInput,
    signal?: AbortSignal,
    onDelta?: (delta: string, accumulated: string) => void,
  ): Promise<PromptOptimizeResult> {
    if (signal?.aborted) throw createAbortError();
    const pending = this.call<PromptOptimizeResult>('optimizePrompt', input);
    const result = await (!signal
      ? pending
      : new Promise<PromptOptimizeResult>((resolve, reject) => {
          const onAbort = () => reject(createAbortError());
          signal.addEventListener('abort', onAbort, { once: true });
          pending.then(
            value => { signal.removeEventListener('abort', onAbort); resolve(value); },
            error => { signal.removeEventListener('abort', onAbort); reject(error); },
          );
        }));
    if (signal?.aborted) throw createAbortError();
    if (onDelta && result?.text) onDelta(result.text, result.text);
    return result;
  }

  getNotificationWebhook() { return this.call<NotificationWebhookConfig>('getNotificationWebhook'); }
  setNotificationWebhook(input: NotificationWebhookUpdate) {
    return this.call<NotificationWebhookConfig>('setNotificationWebhook', input);
  }
  testNotificationWebhook() { return this.call<NotificationWebhookTestResult>('testNotificationWebhook'); }
  getLiveBenchmark() { return this.call<LiveBenchmarkMetrics>('getLiveBenchmark'); }
  holdApproval(threadId: string, proposalId: string) {
    return this.call<{ accepted: true; requestId: string; autoReviewStatus: AutoReviewStatus }>(
      'holdApproval', { threadId, proposalId },
    );
  }
  getThread(threadId: string) { return this.call<Thread>('getThread', { threadId }); }
  getSessionHistory(threadId: string) { return this.call<SessionHistory>('getSessionHistory', { threadId }); }
  getPodLogs(name: string, options?: { previous?: boolean }) {
    return this.call<PodLogsResponse>('getPodLogs', { name, ...(options?.previous && { previous: true }) });
  }
  cancelThread(threadId: string) { return this.call<CancelThreadResponse>('cancelThread', { threadId }); }
  listTools() { return this.call<ToolInventory>('listTools'); }
  runTool(id: string, target: string) { return this.call<ToolRun>('runTool', { id, target }); }
  callRelayMcp(input: { serverId: string; toolName: string; arguments?: Record<string, unknown>; threadId?: string }) {
    return this.call<{
      serverId: string; serverName: string; toolName: string; content: unknown; isError?: boolean; durationMs: number;
    }>('callRelayMcp', input);
  }
  getSpillLog(refId: string, cursor?: string) { return this.call<SpillLogPage>('getSpillLog', { refId, cursor }); }
  submitRouterTasks(input: RouterTaskSubmission) { return this.call<{ threadIds: string[] }>('submitRouterTasks', input); }
  createDiagnosticTask(threadId: string, task: DiagnosticTask) {
    return this.call<{ threadId: string }>('createDiagnosticTask', { threadId, task });
  }

  subscribeStream({ afterId, threadId, onStatus, onResync, onAuthExpired }: StreamOptions, onEvent: (event: ConsoleStreamEvent) => void) {
    return this.bridge.subscribe({ afterId, threadId }, message => {
      if (message.type === 'event') onEvent(message.event);
      else if (message.type === 'resync') onResync?.();
      else if (message.type === 'auth_expired') onAuthExpired?.();
      else onStatus?.(message.status);
    });
  }

  proposeScale(threadId: string, replicas: 2 | 3) {
    return this.call<{ proposalId: string }>('proposeScale', { threadId, replicas });
  }
  proposeRemediation(threadId: string, action: RemediationRequest) {
    return this.call<{ proposalId: string }>('proposeRemediation', { threadId, action });
  }
  approveAction(threadId: string, proposalId?: string) {
    return this.call<ActionAccepted>('approveAction', { threadId, proposalId });
  }
  rejectAndReplan(threadId: string, instruction: string, proposalId?: string) {
    return this.call<ActionAccepted>('rejectAndReplan', { threadId, proposalId, instruction });
  }
}
