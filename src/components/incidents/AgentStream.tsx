import { useState, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Brain,
  Check,
  ChevronRight,
  Database,
  LoaderCircle,
  ShieldCheck,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { AgentTeamMember } from '../../types/domain';
import {
  agentDisplayName,
  assignedWorkerName,
  displayTimestamp,
  hideSessionIds,
  incidentTitle,
  sanitizeDisplayText,
  userFacingText,
  workerName,
} from '../../types/presentation';
import { RoleAvatar } from '../brand/RoleAvatar';
import { workerAvatarRole } from '../brand/avatarRoles';
import { Button } from '../shared/Button';
import { MarkdownContent } from '../shared/MarkdownContent';
import {
  extractStepActivities,
  extractStepSummaryText,
  type AgentTimelineStreamEntry,
  type NormalizedActivity,
} from './agentStreamModel';
import './agent-stream.css';

function formatJson(value: unknown): string {
  return sanitizeDisplayText(JSON.stringify(value, null, 2) ?? '');
}

export function AgentThoughtBlock({
  content,
  running = false,
  defaultOpen = false,
  latencyMs,
  tokens,
}: {
  content: string;
  running?: boolean;
  defaultOpen?: boolean;
  latencyMs?: number;
  tokens?: number;
}) {
  const [open, setOpen] = useState(defaultOpen || running);
  const label = running
    ? '正在思考…'
    : [
        '已思考',
        typeof latencyMs === 'number' && latencyMs > 0 ? `${(latencyMs / 1000).toFixed(2)}s` : '',
        typeof tokens === 'number' && tokens > 0 ? `${tokens} tok` : '',
      ].filter(Boolean).join(' · ');

  return (
    <section className="ag-thought" data-open={open}>
      <button
        type="button"
        className="ag-thought__trigger"
        data-running={running}
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <ChevronRight size={14} className="ag-disclosure__chevron" data-open={open} />
        <Brain size={14} />
        <span className="ag-thought__label">{label}</span>
      </button>
      {open && (
        <div className="ag-thought__body">
          <MarkdownContent source={userFacingText(content)} variant="compact" />
        </div>
      )}
    </section>
  );
}

export function AgentToolActivityRow({
  activity,
  onOpenSpill,
  onOpenTool,
}: {
  activity: NormalizedActivity;
  onOpenSpill?: (refId: string) => void;
  onOpenTool?: (toolName: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const hasDetails = Boolean(activity.args || activity.output || activity.rawName);
  const StatusIcon = activity.status === 'running'
    ? LoaderCircle
    : activity.status === 'failed'
      ? XCircle
      : Check;

  return (
    <div className="ag-activity">
      <div className="ag-activity__row">
        <button
          type="button"
          className="ag-activity__trigger"
          aria-expanded={hasDetails ? open : undefined}
          onClick={() => hasDetails && setOpen(v => !v)}
        >
          {hasDetails && <ChevronRight size={13} className="ag-disclosure__chevron" data-open={open} />}
          <span className="ag-activity__icon" data-status={activity.status}>
            <StatusIcon size={13} className={activity.status === 'running' ? 'spinning' : undefined} />
          </span>
          <span className="ag-activity__summary">{activity.label}</span>
          {activity.meta && <span className="ag-activity__meta">{activity.meta}</span>}
        </button>
        {activity.spill && onOpenSpill && (
          <button
            type="button"
            className="ag-activity__link"
            onClick={() => onOpenSpill(activity.spill!.refId)}
          >
            <Database size={11} />
            <span>查看原始日志 ({activity.spill.totalLines.toLocaleString()} 行)</span>
          </button>
        )}
        {activity.rawName && onOpenTool && (
          <button
            type="button"
            className="ag-activity__link"
            onClick={() => onOpenTool(activity.rawName!)}
          >
            <ArrowUpRight size={11} />
            <span>工具详情</span>
          </button>
        )}
      </div>

      {open && hasDetails && (
        <div className="ag-exec-card">
          <div className="ag-exec-card__head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Terminal size={12} />
              <span>{activity.label}</span>
            </span>
            {activity.rawName && <code>{hideSessionIds(activity.rawName)}</code>}
          </div>
          {activity.args !== undefined && (
            <div className="ag-exec-card__section">
              <div className="ag-exec-card__label">输入参数</div>
              <pre className="ag-exec-card__pre">{formatJson(activity.args)}</pre>
            </div>
          )}
          {activity.output !== undefined && (
            <div className="ag-exec-card__section">
              <div className="ag-exec-card__label">返回结果</div>
              <pre className="ag-exec-card__pre">{formatJson(activity.output)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AgentActivityGroup({
  summary,
  activities,
  running = false,
  onOpenSpill,
  onOpenTool,
}: {
  summary: string;
  activities: NormalizedActivity[];
  running?: boolean;
  onOpenSpill?: (refId: string) => void;
  onOpenTool?: (toolName: string) => void;
}) {
  const [open, setOpen] = useState(running || activities.length === 1);
  if (activities.length === 0) return null;
  if (activities.length === 1) {
    return <AgentToolActivityRow activity={activities[0]} onOpenSpill={onOpenSpill} onOpenTool={onOpenTool} />;
  }
  return (
    <div className="ag-activity-group">
      <button
        type="button"
        className="ag-activity__trigger"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <ChevronRight size={14} className="ag-disclosure__chevron" data-open={open} />
        <Wrench size={13} />
        <span>{summary}</span>
      </button>
      {open && (
        <div className="ag-activity-group__items">
          {activities.map(item => (
            <AgentToolActivityRow
              key={item.id}
              activity={item}
              onOpenSpill={onOpenSpill}
              onOpenTool={onOpenTool}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function AgentTeamCollapseList({
  members,
  onSelectMember,
}: {
  members: readonly AgentTeamMember[];
  onSelectMember?: (agentId: string) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const firstFailedOrRunning = members.find(m => m.status === 'running' || m.status === 'failed');
    return firstFailedOrRunning ? new Set([firstFailedOrRunning.id]) : new Set();
  });

  if (members.length === 0) return null;

  function toggle(id: string) {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="ag-team-strip" aria-label="子智能体协作明细">
      {members.map(member => {
        const open = expandedIds.has(member.id);
        const statusText = { queued: '排队中', running: '执行中', completed: '已完成', failed: '未完成' }[member.status];
        const cleanSummary = member.summary
          ? hideSessionIds(userFacingText(member.summary)).replaceAll(member.id, '子智能体')
          : '';
        return (
          <div key={member.id} className="ag-team-member">
            <button
              type="button"
              className="ag-team-member__head"
              aria-expanded={open}
              onClick={() => toggle(member.id)}
            >
              <ChevronRight size={14} className="ag-disclosure__chevron" data-open={open} />
              <RoleAvatar
                role={member.role}
                state={member.status === 'running' ? 'thinking' : member.status === 'failed' ? 'alert' : 'idle'}
                size={18}
              />
              <strong>{agentDisplayName(member.role)}</strong>
              {typeof member.totalTokens === 'number' && member.totalTokens > 0 && (
                <span className="ag-activity__meta">{member.totalTokens.toLocaleString('zh-CN')} tok</span>
              )}
              <span className="ag-team-member__status" data-status={member.status}>{statusText}</span>
            </button>
            {open && (
              <div className="ag-team-member__body">
                {cleanSummary ? (
                  <MarkdownContent source={cleanSummary} variant="compact" />
                ) : (
                  <p className="muted" style={{ margin: 0 }}>
                    {member.status === 'running' ? '正在执行子任务…' : '暂无文本摘要'}
                  </p>
                )}
                {onSelectMember && (
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="ag-activity__link"
                      onClick={() => onSelectMember(member.id)}
                    >
                      <ArrowUpRight size={11} />
                      <span>在工作台打开此智能体</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const approvalLabels = { pending: '等待审批', approved: '已批准', rejected: '已驳回' } as const;

export function AgentStepTimeline({
  entries,
  rootThreadId,
  workerNames,
  threadRunning = false,
  onOpenSpill,
  onOpenTool,
  onOpenApproval,
  children,
}: {
  entries: AgentTimelineStreamEntry[];
  rootThreadId: string;
  workerNames: ReadonlyMap<string, string>;
  threadRunning?: boolean;
  onOpenSpill?: (refId: string) => void;
  onOpenTool?: (toolName: string) => void;
  onOpenApproval?: (threadId: string, proposalId?: string) => void;
  children?: ReactNode;
}) {
  return (
    <div className="ag-assistant" aria-label="Agent 执行历史">
      {entries.map((entry, idx) => {
        if ('approval' in entry) {
          return (
            <div key={entry.key} className="ag-exec-card" style={{ marginLeft: 0 }}>
              <div className="ag-exec-card__head">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--warning)' }}>
                  <ShieldCheck size={13} />
                  <strong>{approvalLabels[entry.approval.status]} · {userFacingText(entry.approval.proposal.title, '工作负载变更')}</strong>
                </span>
                <time className="mono">{displayTimestamp(entry.approval.timestamp)}</time>
              </div>
              <div className="ag-exec-card__section" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  {entry.approval.instruction ? userFacingText(entry.approval.instruction) : userFacingText(entry.approval.proposal.reason)}
                </span>
                {onOpenApproval && (
                  <Button onClick={() => onOpenApproval(entry.owner.id, entry.approval.proposal.id)}>
                    在 Router 查看提案
                  </Button>
                )}
              </div>
            </div>
          );
        }

        const { step, owner } = entry;
        const prev = idx > 0 ? entries[idx - 1] : null;
        const sameActorAsPrev = Boolean(
          prev &&
          !('approval' in prev) &&
          prev.step.role === step.role &&
          prev.owner.id === owner.id,
        );
        const role = step.roleType === 'worker' ? workerName(step.role, workerNames) : userFacingText(step.role);
        const avatarRole = step.roleType === 'worker' ? workerAvatarRole(step.role) : step.roleType;
        const activities = extractStepActivities(step);
        const summaryText = extractStepSummaryText(step);
        const isLast = idx === entries.length - 1;
        const childLabel = owner.id !== rootThreadId
          ? `${assignedWorkerName(owner, workerNames)} · ${incidentTitle(owner)}`
          : undefined;

        return (
          <div key={entry.key} className="ag-turn">
            {!sameActorAsPrev && (
              <div className="ag-assistant__actor">
                {avatarRole !== 'verify' && <RoleAvatar role={avatarRole} size={18} />}
                <span>{role}</span>
                {childLabel && <span className="muted" style={{ fontWeight: 430 }}>{childLabel}</span>}
                <span className="ag-assistant__stats">
                  {step.latencyMs > 0 && <span>{step.latencyMs}ms</span>}
                  {step.tokens > 0 && <span>· {step.tokens} tok</span>}
                </span>
                <time className="ag-assistant__actor-time">{displayTimestamp(step.timestamp)}</time>
              </div>
            )}

            {step.thinking && (
              <AgentThoughtBlock
                content={step.thinking}
                running={threadRunning && isLast}
                defaultOpen={isLast && !summaryText && activities.length === 0}
                latencyMs={step.latencyMs}
                tokens={sameActorAsPrev ? step.tokens : undefined}
              />
            )}

            {activities.length > 0 && (
              <AgentActivityGroup
                summary={`执行了 ${activities.length} 项工具调用`}
                activities={activities}
                running={threadRunning && isLast}
                onOpenSpill={onOpenSpill}
                onOpenTool={onOpenTool}
              />
            )}

            {summaryText && (
              <div className="ag-response">
                <MarkdownContent source={userFacingText(summaryText)} variant="compact" />
              </div>
            )}
          </div>
        );
      })}
      {children}
    </div>
  );
}
