import type { ControlPlaneBridge } from '../types/controlPlane';
import type { AuthorizationPolicy, AutoReviewStatus, ConsoleSnapshot, DiagnosticTask, LiveBenchmarkMetrics, NotificationWebhookConfig, NotificationWebhookTestResult, NotificationWebhookUpdate, RelayModelOption, RemediationRequest, RouterTaskSubmission, SessionHistory, SpillLogLine, SpillLogPage, Thread } from '../types/domain';
import type { ConsoleStreamEvent, StreamOptions } from '../types/stream';
import type { ToolInventory, ToolRun } from '../types/tools';
import type { ConsoleAvailability } from '../types/domain';
import type { PromptOptimizeInput, PromptOptimizeResult } from '../types/model';
import type { SuperAIOpsApi } from './apiClient';

export class ElectronApiClient implements SuperAIOpsApi {
  constructor(private readonly bridge: ControlPlaneBridge) {}

  getConsoleSnapshot() {
    return this.bridge.request('getConsoleSnapshot') as Promise<ConsoleSnapshot>;
  }

  getConsoleAvailability() {
    return this.bridge.request('getConsoleAvailability') as Promise<ConsoleAvailability>;
  }

  getAuthorizationPolicy() {
    return this.bridge.request('getAuthorizationPolicy') as Promise<AuthorizationPolicy>;
  }

  setAuthorizationPolicy(policy: AuthorizationPolicy) {
    return this.bridge.request('setAuthorizationPolicy', policy) as Promise<AuthorizationPolicy>;
  }

  setActiveRelayModel(model: string) {
    return this.bridge.request('setActiveRelayModel', { model }) as Promise<{ activeModel: string; models?: RelayModelOption[] }>;
  }

  optimizePrompt(input: PromptOptimizeInput) {
    return this.bridge.request('optimizePrompt', input) as Promise<PromptOptimizeResult>;
  }

  getNotificationWebhook() {
    return this.bridge.request('getNotificationWebhook') as Promise<NotificationWebhookConfig>;
  }

  setNotificationWebhook(input: NotificationWebhookUpdate) {
    return this.bridge.request('setNotificationWebhook', input) as Promise<NotificationWebhookConfig>;
  }

  testNotificationWebhook() {
    return this.bridge.request('testNotificationWebhook') as Promise<NotificationWebhookTestResult>;
  }

  getLiveBenchmark() {
    return this.bridge.request('getLiveBenchmark') as Promise<LiveBenchmarkMetrics>;
  }

  holdApproval(threadId: string, proposalId: string) {
    return this.bridge.request('holdApproval', { threadId, proposalId }) as Promise<{
      accepted: true;
      requestId: string;
      autoReviewStatus: AutoReviewStatus;
    }>;
  }

  getThread(threadId: string) {
    return this.bridge.request('getThread', { threadId }) as Promise<Thread>;
  }

  getSessionHistory(threadId: string) {
    return this.bridge.request('getSessionHistory', { threadId }) as Promise<SessionHistory>;
  }

  getPodLogs(name: string, options?: { previous?: boolean }) {
    return this.bridge.request('getPodLogs', { name, ...(options?.previous && { previous: true }) }) as Promise<{
      lines: SpillLogLine[]; previous?: boolean; unavailable?: string;
    }>;
  }

  cancelThread(threadId: string) {
    return this.bridge.request('cancelThread', { threadId }) as Promise<{ threadId: string; status: string }>;
  }

  listTools() {
    return this.bridge.request('listTools') as Promise<ToolInventory>;
  }

  runTool(id: string, target: string) {
    return this.bridge.request('runTool', { id, target }) as Promise<ToolRun>;
  }

  callRelayMcp(input: { serverId: string; toolName: string; arguments?: Record<string, unknown>; threadId?: string }) {
    return this.bridge.request('callRelayMcp', input) as Promise<{
      serverId: string;
      serverName: string;
      toolName: string;
      content: unknown;
      isError?: boolean;
      durationMs: number;
    }>;
  }

  getSpillLog(refId: string, cursor?: string) {
    return this.bridge.request('getSpillLog', { refId, cursor }) as Promise<SpillLogPage>;
  }

  submitRouterTasks(input: RouterTaskSubmission) {
    return this.bridge.request('submitRouterTasks', input) as Promise<{ threadIds: string[] }>;
  }

  createDiagnosticTask(threadId: string, task: DiagnosticTask) {
    return this.bridge.request('createDiagnosticTask', { threadId, task }) as Promise<{ threadId: string }>;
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
    return this.bridge.request('proposeScale', { threadId, replicas }) as Promise<{ proposalId: string }>;
  }

  proposeRemediation(threadId: string, action: RemediationRequest) {
    return this.bridge.request('proposeRemediation', { threadId, action }) as Promise<{ proposalId: string }>;
  }

  approveAction(threadId: string, proposalId?: string) {
    return this.bridge.request('approveAction', { threadId, proposalId }) as Promise<import('../types/stream').ActionAccepted>;
  }

  rejectAndReplan(threadId: string, instruction: string, proposalId?: string) {
    return this.bridge.request('rejectAndReplan', { threadId, proposalId, instruction }) as Promise<import('../types/stream').ActionAccepted>;
  }
}
