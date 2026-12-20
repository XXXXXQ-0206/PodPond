import { FileCode2, HeartPulse, Play } from 'lucide-react';
import { useState } from 'react';
import { useConsole } from '../state/ConsoleContext';
import { RBAC_YAML } from '../services/mockData';
import { RoleAvatar } from '../components/brand/RoleAvatar';
import { Button } from '../components/shared/Button';
import { StatusBadge } from '../components/shared/StatusBadge';
import { DISPLAY_NAMESPACE, createWorkerNames, displayTimestamp, incidentTitle, sanitizeDisplayText, userFacingText, workerName } from '../types/presentation';
import { toolDisplayName } from '../components/tools/toolCatalog';

const policies = [
  { level: 'L0', title: '只读观测', tools: 'k8s_get_pod_diagnostics · query_promql · query_spill_log', outcome: '自动放行', tone: 'healthy' as const },
  { level: 'L1', title: '低危弹性自愈', tools: 'k8s_scale_deployment · 无状态服务 · 1 ≤ replicas ≤ 5', outcome: '约束校验', tone: 'info' as const },
  { level: 'L2', title: '高危变更操作', tools: '镜像回滚 · 资源配额变更 · 有状态依赖恢复', outcome: '人工审批', tone: 'warning' as const },
  { level: 'L3', title: '禁止操作', tools: '任意 bash/exec · 跨 Namespace 删除 · 修改系统命名空间', outcome: '硬拦截', tone: 'critical' as const },
];
const livePolicies = [
  { level: 'L0', title: '只读观测', tools: 'Pod · 事件 · 日志 · 发布 · 服务端点 · 指标', outcome: '允许', tone: 'healthy' as const },
  { level: 'L1', title: '工作负载变更', tools: 'order-api 扩容、镜像回滚、内存限制 · redis-store 零副本恢复', outcome: '人工审批', tone: 'warning' as const },
  { level: 'L2', title: '权限边界', tools: '其他命名空间 · Secret · 容器 exec · 任意写入', outcome: '禁止', tone: 'critical' as const },
];
const decisionsLabel: Record<string, string> = {
  observed: '已观测', approved: '已批准', rejected: '已驳回', completed: '已验证',
  pending: '待审批', RBAC_DENIED: '权限拒绝', unavailable: '未取得数据',
  HITL: '需人工审批', ALLOWED: '已放行', AUTO: '已自动执行',
  cancelled: '已取消',
  INTERCEPTED_HITL: '需人工审批', AUTO_ALLOWED: '已自动放行', HUMAN_APPROVED: '人工已批准',
  REJECTED_STEERED: '已驳回并重规划', DISPATCHED: '已派发', COMPLETED: '已完成', CANCELLED: '已取消',
  locked_manual: '锁定人工审核', fallback_manual: '安全降级人工', auto_rejected_fallback: '模型拒绝降级',
  manual: '手动审批', timeout_auto: '超时自动策略', full_auto: '全自动策略', expired: '提案已过期',
};
const watchdogLabels: Record<string, string> = {
  IDLE: '待命', RUNNING: '执行中', HEALTHY: '正常', STALE: '心跳超时', OFFLINE: '已离线',
  CIRCUIT_BROKEN: '已熔断', LOOP_DETECTED: '检测到循环', SUSPENDED_HITL: '等待审批',
  RECOVERED: '已恢复', RESUMED: '已恢复',
};

function watchdogTone(status: string) {
  if (status === 'CIRCUIT_BROKEN' || status === 'OFFLINE') return 'critical';
  if (status === 'LOOP_DETECTED' || status === 'SUSPENDED_HITL' || status === 'STALE') return 'warning';
  return 'healthy';
}

export function AuditWatchdogPage({ onOpenApproval }: { onOpenApproval: (id: string, proposalId?: string) => void }) {
  const { state, isMock, connection, controlPlane, runWatchdogDrill } = useConsole();
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState('');
  const { watchdogLogs, auditLogs, routerTimeline, threads } = state.snapshot;
  const byId = new Map(threads.map(thread => [thread.id, incidentTitle(thread)]));
  const names = createWorkerNames(threads, watchdogLogs.map(item => item.worker));
  const actorName = (actor: string) => actor === controlPlane?.session?.subject
    ? controlPlane.session.displayName ?? '值班操作员'
    : names.get(actor) ?? (/^[\da-f]{8}-[\da-f-]{27}$/i.test(actor) ? '值班操作员' : actor);
  const decisions = routerTimeline?.filter(item => item.kind === 'approval') ?? [];
  const latest = watchdogLogs[0];
  const watchdogState = latest?.status === 'RUNNING' ? 'thinking'
    : latest && ['STALE', 'OFFLINE', 'LOOP_DETECTED', 'CIRCUIT_BROKEN'].includes(latest.status) ? 'alert' : 'idle';

  async function runDrill() {
    setRunning(true);
    setFeedback('');
    try {
      await runWatchdogDrill();
      setFeedback('演练完成，诊断任务已从检查点恢复。');
    } catch (err) {
      setFeedback(err instanceof Error ? userFacingText(err.message, '演练未完成，请重试。') : '演练未完成，请重试。');
    } finally {
      setRunning(false);
    }
  }

  return <>
    <header className="page-header">
      <div><h1 className="page-title">安全审计与 Watchdog</h1><div className="page-subtitle">RBAC 最小权限 · 工具护栏 · 诊断助手心跳与熔断</div></div>
      <span className="grow" />
      <StatusBadge tone={connection === 'connected' ? 'healthy' : 'warning'}><HeartPulse size={12} />{connection === 'connected' ? '事件流已连接' : '等待连接'}</StatusBadge>
    </header>
    <div className="page-scroll audit-scroll">
      <div className="content-grid two audit-top">
        <section className="panel">
          <header className="panel-head"><span className="trace-role"><RoleAvatar role="guardrail" size={20} /><span className="panel-title">工具权限分级</span></span><code>{DISPLAY_NAMESPACE}</code></header>
          {(isMock ? policies : livePolicies).map(policy => <div className="matrix-row" key={policy.level}>
            <span className="policy-title">{policy.level} · {policy.title}</span>
            <span className="mono muted policy-tools">{policy.tools}</span>
            <StatusBadge tone={policy.tone}>{policy.outcome}</StatusBadge>
          </div>)}
        </section>
        <section className="panel">
          <header className="panel-head"><span className="trace-role"><FileCode2 size={14} /><span className="panel-title">集群访问权限</span></span></header>
          {isMock
            ? <pre className="code-block rbac-code" tabIndex={0} aria-label="命名空间权限策略">{sanitizeDisplayText(RBAC_YAML)}</pre>
            : <div className="panel-body">
              <p><code>podpond-observer</code> · 读取 {DISPLAY_NAMESPACE}</p>
              <p><code>podpond-action-executor</code> · 仅获准的 Deployment 与副本变更</p>
              <p>诊断助手 · 通过只读网关观察，无集群凭证</p>
            </div>}
        </section>
      </div>
      <section className="panel">
        <header className="panel-head"><span className="panel-title">审批记录</span><span className="mono muted">{decisions.length} 条</span></header>
        {decisions.length === 0 && <p className="panel-body muted">暂无审批</p>}
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>事务</th><th>提案</th><th>状态</th><th>人工指令</th><th /></tr></thead>
          <tbody>{decisions.slice().reverse().map(item => item.kind === 'approval' && <tr key={item.id}>
            <td>{byId.get(item.threadId) ?? '历史事务'}</td><td>{userFacingText(item.proposal.title, '工作负载变更')}</td>
            <td><StatusBadge tone={item.status === 'pending' ? 'warning' : item.status === 'approved' ? 'healthy' : 'info'}>
              {{ pending: '待审批', approved: '已批准', rejected: '已驳回' }[item.status] ?? '已记录'}</StatusBadge></td>
            <td>{item.instruction ? userFacingText(item.instruction) : '—'}</td><td><Button onClick={() => onOpenApproval(item.threadId, item.proposal.id)}>查看提案</Button></td>
          </tr>)}</tbody>
        </table></div>
      </section>
      <section className="panel audit-table-panel">
        <header className="panel-head"><span className="panel-title">K8s API 操作审计</span><span className="mono muted">{auditLogs.length} 条</span></header>
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>时间</th><th>操作人 / 事务</th><th>工具</th><th>目标</th><th>结果</th><th>详情</th></tr></thead>
          <tbody>{auditLogs.map(log => <tr key={log.id}>
            <td className="mono muted">{displayTimestamp(log.time)}</td><td>{userFacingText(actorName(log.actor))} {log.thread && <span className="muted">{byId.get(log.thread) ?? '历史事务'}</span>}</td>
            <td>{toolDisplayName(log.tool) ?? '集群操作'}</td><td className="mono">{userFacingText(log.target)}</td>
            <td><StatusBadge tone={log.decision === 'RBAC_DENIED' || log.decision === 'expired' ? 'critical' : /HITL|STEER|REJECT|FALLBACK|LOCKED|CANCEL/i.test(log.decision) ? 'warning' : 'healthy'}>{decisionsLabel[log.decision] ?? '已记录'}</StatusBadge></td>
            <td className="audit-detail">{userFacingText(log.detail, '已记录操作结果。')}</td>
          </tr>)}</tbody>
        </table></div>
      </section>
      <section className="panel">
        <header className="panel-head"><span className="trace-role"><RoleAvatar role="watchdog" state={watchdogState} size={20} /><span className="panel-title">Watchdog 心跳与熔断</span></span>
          {latest && <StatusBadge tone={watchdogTone(latest.status)}>{watchdogLabels[latest.status] ?? '已记录'}</StatusBadge>}
          <span className="grow" />
          {isMock && <Button variant="secondary" icon={<Play size={13} />} disabled={running} onClick={() => void runDrill()}>{running ? '演练进行中…' : '运行熔断演练'}</Button>}
        </header>
        {feedback && <div className="drill-feedback" role="status">{feedback}</div>}
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th>时间</th><th>诊断助手</th><th>心跳</th><th>循环检查</th><th>状态</th><th>活动</th></tr></thead>
          <tbody>{watchdogLogs.map(item => <tr key={item.id}>
            <td className="mono muted">{displayTimestamp(item.time)}</td><td>{workerName(item.worker, names)}</td><td className="mono">{item.heartbeat}</td><td className="mono">{item.loops}</td>
            <td><StatusBadge tone={watchdogTone(item.status)}>{watchdogLabels[item.status] ?? '已记录'}</StatusBadge></td>
            <td>{userFacingText(item.action, '已记录任务状态。')}</td>
          </tr>)}</tbody>
        </table></div>
      </section>
    </div>
  </>;
}
