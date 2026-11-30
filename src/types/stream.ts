import type {
  AuditLog,
  AgentTeamMember,
  AuthorizationPolicy,
  K8sEvent,
  MetricsSample,
  NotificationWebhookConfig,
  PodStatus,
  RouterTimelineItem,
  SpillLogLine,
  SuppressedAlert,
  Thread,
  TraceStep,
  WatchdogEntry,
} from './domain';

export type ConsoleStreamEvent =
  | { id: string; timestamp: string; type: 'router.item'; payload: RouterTimelineItem }
  | { id: string; timestamp: string; type: 'thread.updated'; payload: Thread }
  | { id: string; timestamp: string; type: 'agent.updated'; payload: { threadId: string; agentTeam: AgentTeamMember[] } }
  | { id: string; timestamp: string; type: 'trace.step'; payload: { threadId: string; step: TraceStep } }
  | { id: string; timestamp: string; type: 'trace.delta'; payload: { threadId: string; stepId: string; text: string } }
  | { id: string; timestamp: string; type: 'approval.required'; payload: { threadId: string } }
  | { id: string; timestamp: string; type: 'pod.updated'; payload: PodStatus[] }
  | { id: string; timestamp: string; type: 'pod.log'; payload: { podName: string; line: SpillLogLine } }
  | { id: string; timestamp: string; type: 'k8s.event'; payload: K8sEvent }
  | { id: string; timestamp: string; type: 'metrics.sample'; payload: { threadId: string; sample: MetricsSample } }
  | { id: string; timestamp: string; type: 'fast_path.suppressed'; payload: { rawDelta: number; suppressedDelta: number; alerts: SuppressedAlert[] } }
  | { id: string; timestamp: string; type: 'audit.appended'; payload: AuditLog }
  | { id: string; timestamp: string; type: 'watchdog.updated'; payload: WatchdogEntry }
  | { id: string; timestamp: string; type: 'policy.updated'; payload: AuthorizationPolicy | { notificationSettings: NotificationWebhookConfig } }
  | { id: string; timestamp: string; type: 'stream.completed'; payload: { threadId?: string; message: string } };

export interface StreamOptions {
  threadId?: string;
  afterId?: string;
  onStatus?: (status: 'connecting' | 'connected' | 'disconnected') => void;
  onResync?: () => void;
  onAuthExpired?: () => void;
}

export interface ActionAccepted {
  accepted: true;
  requestId: string;
}
