import type { Thread, TraceStep } from '../../types/domain';
import { AgentStepTimeline } from './AgentStream';

const syntheticThread = (step: TraceStep): Thread => ({
  id: step.id,
  alertName: step.role,
  namespace: '',
  target: '',
  severity: 'info',
  status: 'resolved',
  workerId: step.role,
  routingMode: 'direct',
  createdAt: step.timestamp,
  totalTokens: step.tokens,
  durationMs: step.latencyMs,
  metricsProfile: { memorySeries: [], cpuSeries: [], errorSeries: [], limitMi: 0, labels: [] },
  pendingApproval: null,
  postMortem: '',
  steps: [step],
});

/** Thin compatibility wrapper around the unified AgentStepTimeline. */
export function TraceStepCard({ step, onOpenSpill, onOpenTool, workerNames }: {
  step: TraceStep;
  index: number;
  onOpenSpill: (id: string) => void;
  onOpenTool?: (toolName: string) => void;
  threadLabel?: string;
  workerNames: ReadonlyMap<string, string>;
}) {
  const owner = syntheticThread(step);
  return (
    <AgentStepTimeline
      entries={[{ key: step.id, time: 0, owner, step }]}
      rootThreadId={owner.id}
      workerNames={workerNames}
      onOpenSpill={onOpenSpill}
      onOpenTool={onOpenTool}
    />
  );
}
