import type { SuperAIOpsApi } from './apiClient';
import type { ConsoleStreamEvent, StreamOptions } from '../types/stream';
import { MockSseEngine } from './mockSseEngine';
import type { AuthorizationPolicy, DiagnosticTask, RemediationRequest, RouterTaskSubmission } from '../types/domain';

export class MockApiClient implements SuperAIOpsApi {
  constructor(readonly engine = new MockSseEngine()) {}

  async getConsoleSnapshot() { return this.engine.getSnapshot(); }
  async getAuthorizationPolicy() { return this.engine.getAuthorizationPolicy(); }
  async setAuthorizationPolicy(policy: AuthorizationPolicy) { return this.engine.setAuthorizationPolicy(policy); }
  async setActiveRelayModel(model: string) { return this.engine.setActiveRelayModel(model); }
  async holdApproval(threadId: string, proposalId: string) { return this.engine.holdApproval(threadId, proposalId); }
  async getPodLogs(name: string, options?: { previous?: boolean }) { return this.engine.getPodLogs(name, options?.previous); }
  async cancelThread(threadId: string) { return this.engine.cancelThread(threadId); }
  async submitRouterTasks(input: RouterTaskSubmission) { return this.engine.submitRouterTasks(input); }
  async createDiagnosticTask(parentThreadId: string, task: DiagnosticTask) {
    return this.engine.createDiagnosticTask(parentThreadId, task);
  }

  async getThread(threadId: string) {
    const thread = this.engine.getThread(threadId);
    if (!thread) throw new Error(`找不到 Thread ${threadId}`);
    return thread;
  }

  async getSessionHistory(threadId: string) {
    const snapshot = this.engine.getSnapshot();
    const thread = snapshot.threads.find(item => item.id === threadId);
    if (!thread) throw new Error('找不到会话');
    const relatedThreads = [];
    const ids = new Set([threadId]);
    for (const parent of ids) {
      for (const item of snapshot.threads) {
        if (item.parentThreadId !== parent || ids.has(item.id)) continue;
        relatedThreads.push(item);
        ids.add(item.id);
      }
    }
    const routerTimeline = snapshot.routerTimeline?.filter(item =>
      (item.threadId && ids.has(item.threadId)) || item.threadIds?.some(id => ids.has(id))) ?? [];
    return { thread, relatedThreads, routerTimeline };
  }

  subscribeStream(options: StreamOptions, onEvent: (event: ConsoleStreamEvent) => void) {
    return this.engine.subscribe(options, onEvent);
  }

  approveAction(threadId: string, proposalId?: string) { return this.engine.approveAction(threadId, proposalId); }
  async proposeScale(threadId: string, replicas: 2 | 3) { return this.engine.proposeScale(threadId, replicas); }
  async proposeRemediation(threadId: string, action: RemediationRequest) {
    return this.engine.proposeRemediation(threadId, action);
  }
  rejectAndReplan(threadId: string, instruction: string, proposalId?: string) {
    return this.engine.rejectAndReplan(threadId, instruction, proposalId);
  }
  async getSpillLog(refId: string, cursor?: string) {
    const spill = await this.engine.getSpillLog(refId, cursor);
    if (!spill) throw new Error(`找不到 Spill 引用 ${refId}`);
    return spill;
  }
}
