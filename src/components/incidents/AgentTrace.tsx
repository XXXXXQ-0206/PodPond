import { GitBranch, ShieldCheck } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { AgentTeamMember, RouterTimelineItem, Thread } from '../../types/domain';
import { assignedWorkerName, displayTimestamp, incidentResource, incidentTitle, threadDisplayStatus, userFacingText, type ThreadDisplayStatus } from '../../types/presentation';
import { Button } from '../shared/Button';
import { MarkdownContent } from '../shared/MarkdownContent';
import { AgentStepTimeline, AgentTeamCollapseList } from './AgentStream';
import type { AgentTimelineStreamEntry } from './agentStreamModel';
import { IncidentStatus } from './IncidentStatus';

type Approval = Extract<RouterTimelineItem, { kind: 'approval' }>;
const emptyThreads: Thread[] = [];
const emptyApprovals: Approval[] = [];

function timeInDay(value: string) {
  const pieces = value.match(/(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
  if (!pieces) return 0;
  return (Number(pieces[1]) * 3600 + Number(pieces[2]) * 60 + Number(pieces[3])) * 1000 +
    Number((pieces[4] ?? '').padEnd(3, '0').slice(0, 3));
}

function collectTeamMembers(threads: readonly Thread[]): AgentTeamMember[] {
  const seen = new Set<string>();
  const result: AgentTeamMember[] = [];
  for (const owner of threads) {
    for (const member of owner.agentTeam ?? []) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);
      result.push(member);
    }
  }
  return result;
}

export function AgentTrace({ thread, status, relatedThreads = emptyThreads, approvals = emptyApprovals, workerNames, onOpenSpill, onOpenApproval, onOpenTool, onOpenResource }: {
  thread?: Thread;
  status?: ThreadDisplayStatus;
  relatedThreads?: Thread[];
  approvals?: Approval[];
  workerNames: ReadonlyMap<string, string>;
  onOpenSpill: (refId: string) => void;
  onOpenApproval?: (threadId: string, proposalId?: string) => void;
  onOpenTool?: (toolName: string) => void;
  onOpenResource?: (target: string) => void;
}) {
  const [follow, setFollow] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const threads = thread ? [thread, ...relatedThreads] : [];
  const totalSteps = threads.reduce((sum, item) => sum + item.steps.length, 0);
  const tail = threads.map(item => item.steps.at(-1)?.thinking?.length ?? 0).join(':');
  useLayoutEffect(() => {
    if (follow && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [follow, tail, totalSteps, approvals.length, thread?.id, thread?.status]);

  if (!thread) return <div className="empty-state">选择一项事务查看执行轨迹</div>;
  const displayStatus = status ?? threadDisplayStatus(thread);
  const start = timeInDay(thread.createdAt);
  const created = Date.parse(thread.createdAt);
  function offset(timestamp: string) {
    const instant = Date.parse(timestamp);
    if (Number.isFinite(instant) && Number.isFinite(created)) return instant - created;
    const t = timeInDay(timestamp);
    return t >= start ? t - start : t - start + 86_400_000;
  }
  const entries: AgentTimelineStreamEntry[] = [];
  for (const owner of threads) {
    for (const step of owner.steps) entries.push({ key: owner.id + ':' + step.id, time: offset(step.timestamp), owner, step });
    for (const approval of approvals.filter(item => item.threadId === owner.id)) {
      entries.push({ key: approval.id, time: offset(approval.timestamp), owner, approval });
    }
  }
  entries.sort((a, b) => a.time - b.time);
  const count = (field: 'totalTokens' | 'durationMs') => threads.reduce((sum, item) => sum + item[field], 0);
  const pending = threads.filter(item => item.pendingApproval && approvals.every(approval => approval.proposal.id !== item.pendingApproval?.id));
  const objective = thread.objective ?? thread.diagnostic?.objective;
  const teamMembers = collectTeamMembers(threads);

  return <>
    <div className="pane-heading">
      <span className="trace-role"><GitBranch size={15} />执行轨迹</span>
      <span className="grow" />
      <span className="mono muted">{totalSteps} 步 · {count('totalTokens').toLocaleString()} tok · {(count('durationMs') / 1000).toFixed(2)} s</span>
      <Button aria-pressed={follow} title="跟踪最新步骤" onClick={() => setFollow(!follow)}>{follow ? '跟踪中' : '跟踪最新'}</Button>
    </div>
    <div ref={viewport} className="trace-scroll" key={thread.id} aria-label="轨迹步骤">
      <div className="ag-stream">
        <header className="incident-heading ag-header">
          <div className="ag-header__main">
            <div className="ag-header__eyebrow">
              <IncidentStatus status={displayStatus} />
              <time className="mono muted">{displayTimestamp(thread.createdAt)}</time>
            </div>
            <h2>{incidentTitle(thread)}</h2>
            <div className="incident-meta">
              {onOpenResource ? <button type="button" className="spill-button" onClick={() => onOpenResource(thread.target)}><code>{incidentResource(thread)}</code></button> : <code>{incidentResource(thread)}</code>}
              <span>·</span><span>{assignedWorkerName(thread, workerNames)}</span>
            </div>
            {displayStatus === 'retrying' && thread.retryAt && <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>计划重试 {displayTimestamp(thread.retryAt)}</p>}
          </div>
        </header>

        {objective && (
          <div className="ag-prompt" aria-label="排查任务目标">
            <div className="ag-prompt__bubble">
              <MarkdownContent source={userFacingText(objective)} variant="compact" />
            </div>
          </div>
        )}

        {teamMembers.length > 0 && <AgentTeamCollapseList members={teamMembers} />}

        <AgentStepTimeline
          entries={entries}
          rootThreadId={thread.id}
          workerNames={workerNames}
          threadRunning={displayStatus === 'running'}
          onOpenSpill={onOpenSpill}
          onOpenTool={onOpenTool}
          onOpenApproval={onOpenApproval}
        >
          {entries.length === 0 && (
            <p role={displayStatus === 'running' ? 'status' : undefined} className="muted" style={{ margin: 0, fontSize: 12.5 }}>
              {displayStatus === 'running' ? '正在接收诊断进展…' : '等待执行轨迹记录'}
            </p>
          )}
          {onOpenApproval && pending.map(item => (
            <div className="events-approval-link" key={item.id}>
              <Button icon={<ShieldCheck size={14} />} onClick={() => onOpenApproval(item.id, item.pendingApproval?.id)}>
                审阅 {userFacingText(item.pendingApproval?.title ?? '')}
              </Button>
            </div>
          ))}
        </AgentStepTimeline>
      </div>
    </div>
  </>;
}
