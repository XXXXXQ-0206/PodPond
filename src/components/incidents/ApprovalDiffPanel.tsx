import { AlertTriangle, Bot, Check, Clock, GitPullRequest, Lock, Send, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ApprovalDiff, Thread } from '../../types/domain';
import { sanitizeDisplayText, userFacingText } from '../../types/presentation';
import { Button } from '../shared/Button';
import { MarkdownContent } from '../shared/MarkdownContent';

interface Props {
  thread?: Thread;
  proposal?: ApprovalDiff;
  disposition?: 'pending' | 'approved' | 'rejected' | 'superseded';
  instructionHistory?: string;
  onApprove: (id: string, proposalId?: string) => Promise<void>;
  onReject: (id: string, instruction: string, proposalId?: string) => Promise<void>;
  onHoldAutoReview?: (id: string, proposalId: string) => Promise<void>;
}

function secondsRemaining(iso?: string, nowMs = Date.now()): number | null {
  if (!iso) return null;
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return null;
  return Math.max(0, Math.ceil((target - nowMs) / 1000));
}

export function ApprovalDiffPanel({ thread, proposal, disposition = 'pending', instructionHistory, onApprove, onReject, onHoldAutoReview }: Props) {
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const approval = proposal ?? thread?.pendingApproval;
  const actionable = Boolean(thread && approval && disposition === 'pending' && thread.pendingApproval?.id === approval.id);
  const autoStatus = approval?.autoReviewStatus;
  const scheduled = Boolean(actionable && autoStatus === 'scheduled' && approval?.autoReviewAt);

  useEffect(() => {
    if (!scheduled) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [scheduled, approval?.autoReviewAt]);

  if (!thread || !approval) return <div className="empty-state"><Check size={20} /><span>{thread?.status === 'running' ? '诊断助手正在处理' : '没有待审变更'}</span></div>;
  const status = { pending: actionable ? '等待审批' : '提案已更新', approved: '已批准', rejected: '已驳回', superseded: '已替换' }[disposition];
  const remainingSec = scheduled ? secondsRemaining(approval.autoReviewAt, nowMs) : null;
  const canLockManual = Boolean(actionable && onHoldAutoReview && (autoStatus === 'scheduled' || autoStatus === 'reviewing'));

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); } catch (cause) {
      setError(cause instanceof Error ? userFacingText(cause.message, '提交失败，请重试。') : '提交失败，请重试。');
    } finally { setBusy(false); }
  }

  return <section className="approval-panel">
    <header className="approval-header"><div><span className="trace-role" style={{ color: actionable ? 'var(--warning)' : 'var(--text-secondary)' }}><GitPullRequest size={14} /> 高危变更 · {status}</span>
      <h2 className="approval-title">{userFacingText(approval.title, '工作负载变更')}</h2>
      <div className="approval-reason"><MarkdownContent source={userFacingText(approval.reason, '请核对目标与变更内容，再作出审批决定。')} variant="compact" /></div>
    </div></header>
    <div className="file-strip mono">{userFacingText(approval.targetResource)}</div>
    {actionable && autoStatus && autoStatus !== 'manual' && (
      <div className={`approval-auto-banner is-${autoStatus}`} role="status">
        {autoStatus === 'scheduled' && (
          <span>
            <Clock size={13} />{' '}
            {approval.reviewPolicy === 'full_auto'
              ? '全自动审批模式：即将提交模型独立复核安全性…'
              : `无人应答自动审批：将在 ${remainingSec ?? 0}s 后自动交由模型独立复核`}
          </span>
        )}
        {autoStatus === 'reviewing' && (
          <span><Bot size={13} /> 模型正在进行独立安全复核，随时可手动接管…</span>
        )}
        {autoStatus === 'locked_manual' && (
          <span><Lock size={13} /> 已锁定为手动审批：{userFacingText(approval.autoReviewReason ?? '自动审批不会介入')}</span>
        )}
        {autoStatus === 'fallback_manual' && (
          <span><AlertTriangle size={13} /> 已安全降级为人工审核：{userFacingText(approval.autoReviewReason ?? '请手动核对后决定是否执行')}</span>
        )}
        {canLockManual && (
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            icon={<Lock size={12} />}
            onClick={() => void perform(() => onHoldAutoReview!(thread.id, approval.id))}
          >
            锁定为人工审核
          </Button>
        )}
      </div>
    )}
    <div className="approval-preview diff-code" aria-label="变更摘要">{approval.yamlDiff.filter(line => line.kind !== 'context').map((line, i) =>
      <div key={i} className={'diff-line ' + line.kind}><span className="diff-sign">{line.kind === 'add' ? '+' : '−'}</span><code>{sanitizeDisplayText(line.text.trimStart())}</code></div>
    )}</div>
    <details className="approval-diff"><summary>完整 YAML Diff</summary><div className="diff-code" tabIndex={0} aria-label="YAML 变更">{approval.yamlDiff.map((line, i) =>
      <div key={i} className={'diff-line ' + line.kind}><span className="diff-sign">{line.kind === 'add' ? '+' : line.kind === 'delete' ? '−' : ' '}</span><code>{sanitizeDisplayText(line.text)}</code></div>
    )}</div></details>
    {instructionHistory && <div className="approval-instruction"><strong>值班人员补充说明</strong>
      <MarkdownContent source={userFacingText(instructionHistory)} variant="compact" /></div>}
    {actionable && <div className="approval-actions">
      <Button variant="primary" disabled={busy} onClick={() => void perform(() => onApprove(thread.id, approval.id))} icon={<Check size={14} />}>批准执行</Button>
      <Button variant="secondary" disabled={busy} aria-expanded={editing} onClick={() => setEditing(!editing)} icon={<Undo2 size={13} />}>驳回并补充指令</Button>
    </div>}
    {actionable && editing && <form className="steer-form" onSubmit={event => {
      event.preventDefault();
      if (instruction.trim()) void perform(() => onReject(thread.id, instruction.trim(), approval.id));
    }}>
      <label>给 Router 的补充要求<textarea autoFocus className="steer-input" value={instruction} onChange={event => setInstruction(event.target.value)}
        maxLength={1200} placeholder={approval.resolutionType === 'scale' ? '填写驳回原因' : approval.resolutionType === 'restore_redis' ? '例如：先复查 Redis 端点，再恢复依赖' : '例如：保留镜像，将内存 Limit 提至 1Gi 观察'} /></label>
      <Button type="submit" disabled={!instruction.trim() || busy} icon={<Send size={13} />}>{approval.resolutionType === 'scale' ? '确认驳回' : '提交指令并重新规划'}</Button>
    </form>}
    {error && <p className="action-error" role="alert">{error}</p>}
  </section>;
}
