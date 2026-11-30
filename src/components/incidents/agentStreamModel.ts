import type { RouterTimelineItem, Thread, TraceStep } from '../../types/domain';
import { toolDisplayName } from '../tools/toolCatalog';

type ApprovalItem = Extract<RouterTimelineItem, { kind: 'approval' }>;

export interface NormalizedActivity {
  id: string;
  label: string;
  rawName?: string;
  status: 'running' | 'completed' | 'failed';
  meta?: string;
  args?: unknown;
  output?: unknown;
  textSummary?: string;
  spill?: { refId: string; inlineTokens: number; totalLines: number };
}

export type AgentTimelineStreamEntry =
  | { key: string; time: number; owner: Thread; step: TraceStep }
  | { key: string; time: number; owner: Thread; approval: ApprovalItem };

const OBSERVATION_HUMAN: Record<string, string> = {
  readiness: '就绪状态',
  events: '近期事件',
  logs: '容器日志',
  rollout: '发布版本',
  endpoints: '服务端点',
  metrics: '资源指标',
};

function summarizeObservationArgs(args: unknown): string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  const obs = (args as Record<string, unknown>).observation;
  if (typeof obs === 'string' && OBSERVATION_HUMAN[obs]) return OBSERVATION_HUMAN[obs];
  return '';
}

export function extractStepActivities(step: TraceStep): NormalizedActivity[] {
  const activities: NormalizedActivity[] = [];
  if (step.executionTrace && step.executionTrace.length > 0) {
    let pendingCall: {
      tool?: string;
      arguments?: Record<string, string>;
    } | null = null;
    step.executionTrace.forEach((evt, idx) => {
      if (evt.kind === 'tool_call') {
        if (pendingCall) {
          const obs = summarizeObservationArgs(pendingCall.arguments);
          const display = toolDisplayName(pendingCall.tool ?? '') ?? '只读工具调用';
          activities.push({
            id: `${step.id}:et:${idx}`,
            label: obs ? `${display} · ${obs}` : display,
            rawName: pendingCall.tool,
            status: 'completed',
            args: pendingCall.arguments,
          });
        }
        pendingCall = { tool: evt.tool, arguments: evt.arguments };
      } else if (evt.kind === 'observation') {
        const toolName = evt.tool ?? pendingCall?.tool ?? '';
        const args = pendingCall?.arguments ?? evt.arguments;
        const obs = summarizeObservationArgs(args);
        const display = toolDisplayName(toolName) ?? '只读观测';
        const outputObj = evt.output;
        const hasErr = Boolean(
          outputObj && typeof outputObj === 'object' && ('error' in outputObj || (outputObj as Record<string, unknown>).isError === true),
        );
        activities.push({
          id: `${step.id}:et:${idx}`,
          label: obs ? `${display} · ${obs}` : display,
          rawName: toolName,
          status: hasErr ? 'failed' : 'completed',
          args,
          output: outputObj,
        });
        pendingCall = null;
      }
    });
    if (pendingCall) {
      const obs = summarizeObservationArgs((pendingCall as { arguments?: unknown }).arguments);
      const tName = (pendingCall as { tool?: string }).tool ?? '';
      const display = toolDisplayName(tName) ?? '工具调用';
      activities.push({
        id: `${step.id}:et:tail`,
        label: obs ? `${display} · ${obs}` : display,
        rawName: tName,
        status: 'completed',
        args: (pendingCall as { arguments?: unknown }).arguments,
      });
    }
  }

  if (step.toolCall && activities.length === 0) {
    const obs = summarizeObservationArgs(step.toolCall.args);
    const display = toolDisplayName(step.toolCall.name) ?? '诊断工具调用';
    const out = step.toolCall.output;
    const hasErr = Boolean(out && typeof out === 'object' && 'error' in out);
    activities.push({
      id: `${step.id}:tc`,
      label: obs ? `${display} · ${obs}` : display,
      rawName: step.toolCall.name,
      status: hasErr ? 'failed' : 'completed',
      meta: step.latencyMs > 0 ? `${step.latencyMs}ms` : undefined,
      args: step.toolCall.args,
      output: step.toolCall.output,
      spill: step.inlineSpill,
    });
  } else if (step.inlineSpill && activities.length > 0) {
    activities[activities.length - 1].spill = step.inlineSpill;
  } else if (step.inlineSpill) {
    activities.push({
      id: `${step.id}:spill`,
      label: '日志压缩归档',
      status: 'completed',
      spill: step.inlineSpill,
    });
  }
  return activities;
}

export function extractStepSummaryText(step: TraceStep): string | undefined {
  const summaries = step.executionTrace
    ?.filter(evt => evt.kind === 'summary' && evt.text?.trim())
    .map(evt => evt.text!.trim()) ?? [];
  if (summaries.length === 0) return undefined;
  return summaries.join('\n\n');
}
