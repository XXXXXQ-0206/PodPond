export type ThreadStatus = 'queued' | 'running' | 'pending_approval' | 'resolved';
export type ThreadOutcome = 'diagnosis_failed' | 'observation_unavailable' | 'health_verified' | 'verification_failed' | 'cancelled';
export type Severity = 'critical' | 'warning' | 'info';
export type DiffKind = 'context' | 'add' | 'delete';
export type AuthorizationMode = 'manual' | 'timeout_auto' | 'full_auto';
export type ThinkingLevel = 'none' | 'low' | 'mid' | 'high' | 'max' | 'ultra';

export interface RouterAttachment {
  name: string;
  kind: 'text' | 'image';
  mimeType?: string;
  size: number;
  content: string;
}

export interface RouterAttachmentSummary {
  name: string;
  kind: 'text' | 'image';
  mimeType?: string;
  size: number;
  preview?: string;
}

export interface RelayModelOption {
  id: string;
  label: string;
  profileId?: string;
  provider?: string;
}
export type AutoReviewStatus =
  | 'manual'
  | 'scheduled'
  | 'reviewing'
  | 'locked_manual'
  | 'fallback_manual'
  | 'auto_approved'
  | 'manual_approved';

export interface AuthorizationPolicy {
  mode: AuthorizationMode;
  timeoutSeconds: number;
}

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

export interface ApprovalDiff {
  id: string;
  title: string;
  toolName: string;
  riskLevel: 'HIGH_RISK';
  targetResource: string;
  reason: string;
  resolutionType: 'rollback' | 'patch_limit' | 'restore_redis' | 'scale';
  memoryLimit?: string;
  replicas?: 2 | 3;
  yamlDiff: DiffLine[];
  reviewPolicy?: AuthorizationMode;
  autoReviewStatus?: AutoReviewStatus;
  autoReviewAt?: string;
  autoReviewReason?: string;
}

export type RemediationRequest =
  | { kind: 'increase_memory_limit'; memoryMiB: number }
  | { kind: 'rollback_image' | 'recover_redis' };

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  output: Record<string, unknown>;
}

export interface SpillReference {
  refId: string;
  inlineTokens: number;
  totalLines: number;
  ratio: string;
}

export interface TraceStep {
  id: string;
  role: string;
  roleType: 'router' | 'worker' | 'guardrail' | 'human' | 'verify';
  timestamp: string;
  latencyMs: number;
  tokens: number;
  thinking?: string;
  toolCall?: ToolCall;
  inlineSpill?: SpillReference;
  executionTrace?: Array<{
    kind: 'tool_call' | 'observation' | 'summary';
    tool?: string;
    arguments?: Record<string, string>;
    output?: Record<string, unknown>;
    resourceRefs?: string[];
    text?: string;
  }>;
}

export interface MetricsProfile {
  memorySeries: number[];
  cpuSeries: number[];
  errorSeries: number[];
  errorAvailable?: boolean;
  limitMi: number;
  labels: string[];
  timestamps?: number[];
}

export interface Thread {
  id: string;
  routerTurnThreadId?: string;
  routerResult?: string;
  thinkingLevel?: ThinkingLevel;
  model?: string;
  attachments?: RouterAttachmentSummary[];
  agentTeam?: AgentTeamMember[];
  parentThreadId?: string;
  diagnostic?: DiagnosticTask;
  resourceRefs?: string[];
  target: string;
  namespace: string;
  alertName: string;
  severity: Severity;
  status: ThreadStatus;
  outcome?: ThreadOutcome | null;
  retryAt?: string | null;
  taskState?: 'verifying' | null;
  workerId: string;
  workerReused?: boolean;
  objective?: string;
  routingMode: string;
  createdAt: string;
  durationMs: number;
  totalTokens: number;
  metricsProfile: MetricsProfile;
  pendingApproval: ApprovalDiff | null;
  postMortem: string | null;
  steps: TraceStep[];
}

export interface AgentTeamMember {
  id: string;
  role: 'lead' | 'diagnostician' | 'recovery_reviewer';
  parentRole?: AgentTeamMember['role'];
  label: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  startedAt?: string;
  finishedAt?: string;
  totalTokens?: number;
  summary?: string;
}

export interface DiagnosticTask {
  objective: string;
  target: string;
  observation: import('./tools').ToolObservation;
}

interface RouterTimelineBase {
  id: string;
  timestamp: string;
  threadId?: string;
  threadIds?: string[];
}

export type RouterTimelineItem = RouterTimelineBase & (
  | { kind: 'message'; role: 'user' | 'router'; text: string; thinkingLevel?: ThinkingLevel; model?: string; attachments?: RouterAttachmentSummary[] }
  | { kind: 'dispatch'; threadId: string; workerId: string; text: string; reused: boolean }
  | {
      kind: 'approval';
      threadId: string;
      workerId: string;
      proposal: ApprovalDiff;
      status: 'pending' | 'approved' | 'rejected';
      instruction?: string;
    }
);

export interface SessionHistory {
  thread: Thread;
  relatedThreads: Thread[];
  routerTimeline: RouterTimelineItem[];
}

export type RouterTaskSubmission =
  | {
      message: string;
      contextThreadId?: string;
      thinkingLevel?: ThinkingLevel;
      model?: string;
      attachments?: RouterAttachment[];
      objectives?: never;
      threadId?: never;
    }
  | { objectives: string[]; threadId?: string; message?: never; contextThreadId?: never; thinkingLevel?: never; model?: never; attachments?: never };

export interface PodStatus {
  name: string;
  replicaSet?: string;
  deployment: string;
  namespace: string;
  ready: string;
  status: string;
  restarts: number;
  age: string;
  cpu: string;
  memory: string;
  image: string;
  node: string;
}

export interface K8sEvent {
  id: string;
  threadId?: string;
  time: string;
  type: 'Warning' | 'Normal';
  reason: string;
  object: string;
  message: string;
}

export interface SuppressedAlert {
  id: string;
  time: string;
  alert: string;
  target: string;
  rule: string;
  reason: string;
}

export interface AuditLog {
  id: string;
  time: string;
  actor: string;
  thread: string;
  tool: string;
  target: string;
  risk: string;
  decision: string;
  detail: string;
}

export interface WatchdogEntry {
  id: string;
  time: string;
  worker: string;
  heartbeat: string;
  status: string;
  loops: string | number;
  action: string;
}

export interface MetricsSample {
  timestamp: number;
  cpuPercent: number;
  memoryMi: number;
  errorPercent: number;
}

export interface SpillLogLine {
  number: number;
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'FATAL';
  text: string;
  highlight?: boolean;
}

export interface SpillLogPage {
  refId: string;
  podName: string;
  namespace: string;
  totalLines: number;
  compressedTokens: number;
  compressionRatio: string;
  lines: SpillLogLine[];
  nextCursor?: string;
}

export type NotifyEventName = 'pending_proposal' | 'auto_approved' | 'auto_rejected_fallback' | 'execution_completed';

export interface NotificationWebhookConfig {
  configured: boolean;
  enabled: boolean;
  maskedUrl: string;
  events: NotifyEventName[];
  usingEnvDefault?: boolean;
}

export interface NotificationWebhookUpdate {
  enabled: boolean;
  url?: string;
  events: NotifyEventName[];
  clearUrl?: boolean;
}

export interface NotificationWebhookTestResult {
  ok: boolean;
  statusCode: number;
  latencyMs: number;
  detail: string;
}

export interface LiveBenchmarkMetrics {
  generatedAt: string;
  summary: {
    rawAlertCount: number;
    suppressedCount: number;
    filterRatePct: number;
    totalThreads: number;
    resolvedThreads: number;
    pendingApprovals: number;
    totalProposals: number;
    totalTokens: number;
    meanTokensPerThread: number;
    httpRequests: number;
  };
  latency: {
    diagnosticCount: number;
    p50Ms: number;
    p95Ms: number;
    meanMs: number;
    proposalE2EMeanMs: number;
    recentSamples: Array<{
      threadId: string;
      target: string;
      alertName: string;
      status: string;
      durationMs: number;
      tokens: number;
      createdAt: string;
    }>;
  };
  suppressionByRule: Record<string, number>;
  policyMix: Record<string, number>;
}

export interface ConsoleSnapshot {
  capabilities?: { scaleApproval: boolean; remediationApproval?: boolean; normaWorker: boolean };
  authorizationPolicy?: AuthorizationPolicy;
  notificationSettings?: NotificationWebhookConfig;
  cursor?: string;
  routerTimeline?: RouterTimelineItem[];
  podLogs?: Record<string, SpillLogLine[]>;
  threads: Thread[];
  pods: PodStatus[];
  events: K8sEvent[];
  suppressedAlerts: SuppressedAlert[];
  auditLogs: AuditLog[];
  watchdogLogs: WatchdogEntry[];
  rawAlertCount: number;
  suppressedCount: number;
}

export interface ConsoleAvailability {
  cluster: 'ready' | 'unavailable' | 'disabled';
  modelRelay: 'online' | 'offline' | 'disabled';
  activeModel?: string;
  models?: RelayModelOption[];
}

export type ChaosScenarioId = 'oom-leak' | 'cpu-spike' | 'redis-outage' | 'noise-storm';
