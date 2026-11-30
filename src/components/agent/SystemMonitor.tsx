import { Activity, Bell, CircleAlert, ShieldAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useConsole } from '../../state/ConsoleContext';
import type { PodStatus, Thread } from '../../types/domain';
import { groupIncidents, incidentResource, incidentTitle, threadDisplayStatus, threadNeedsAttention, threadStatusPresentation, userFacingText } from '../../types/presentation';
import { K3sInspector } from '../cluster/K3sInspector';
import type { ResourceScope, ResourceTab } from '../cluster/resourceScope';
import { FastPathFunnel } from '../incidents/FastPathFunnel';
import { SuppressedAlertsDialog } from '../incidents/SuppressedAlertsDialog';
import type { RouterLocation } from './RouterConversation';

interface SystemMonitorProps {
  onLocate: (location: RouterLocation) => void;
  thread?: Thread;
  resourceTab?: ResourceTab;
  onResourceTab?: (tab: ResourceTab) => void;
  onClearScope?: () => void;
  onOpenCluster?: (scope: ResourceScope, tab: ResourceTab) => void;
  onOpenLogs?: (pod: PodStatus) => void;
}

export function SystemMonitor({
  onLocate,
  thread,
  resourceTab = 'pods',
  onResourceTab,
  onClearScope,
  onOpenCluster,
  onOpenLogs,
}: SystemMonitorProps) {
  const { state, connection, isMock, availability } = useConsole();
  const [suppressedOpen, setSuppressedOpen] = useState(false);
  const threads = state.snapshot.threads;
  const alerts = useMemo(() => groupIncidents(threads).filter(entry => entry.status !== 'resolved').map(entry => entry.root), [threads]);
  const proposals = threads.filter(item => item.pendingApproval);
  const statuses = threads.map(item => ({ thread: item, status: threadDisplayStatus(item, availability) }));
  const needsAttention = statuses.filter(item => threadNeedsAttention(item.status));
  const running = statuses.filter(item => item.status === 'running' || item.status === 'verifying').length;
  const retrying = statuses.filter(item => item.status === 'retrying').length;
  const queued = statuses.filter(item => item.status === 'queued').length;
  const waitingForRelay = statuses.filter(item => item.status === 'waiting_for_relay').length;
  const waitingForCluster = statuses.filter(item => item.status === 'waiting_for_cluster').length;
  const queueSummary = [running && `${running} 项执行中`, queued && `${queued} 项排队`, retrying && `${retrying} 项等待重试`,
    waitingForRelay && `${waitingForRelay} 项等待中继`, waitingForCluster && `${waitingForCluster} 项等待集群`]
    .filter(Boolean).join(' · ');
  const connectionLabel = { connected: '已连接', connecting: '正在连接', disconnected: '连接断开' }[connection];
  const clusterLabel = availability && { ready: '可访问', unavailable: '暂不可用', disabled: '未配置' }[availability.cluster];
  const relayLabel = availability && { online: '在线', offline: '离线', disabled: '未启用' }[availability.modelRelay];
  const hasClusterPanel = Boolean(onResourceTab && onClearScope && onOpenCluster && onOpenLogs);
  const hasActiveQueue = proposals.length > 0 || needsAttention.length > 0 || alerts.length > 0;

  return <>
    <div className="pane-heading">
      <span className="trace-role"><Activity size={14} />{hasClusterPanel ? '系统与集群' : '系统状态'}</span>
    </div>
    <div className="system-monitor-body">
      <dl className="system-connections">
        <div><dt>{isMock ? '模拟事件流' : '控制面事件流'}</dt><dd className={connection === 'disconnected' ? 'is-warning' : undefined}>{connectionLabel}</dd></div>
        {!isMock && <>
          <div><dt>集群资源</dt><dd className={availability?.cluster === 'unavailable' ? 'is-warning' : undefined}>{clusterLabel ?? '状态未知'}</dd></div>
          <div><dt>模型中继</dt><dd className={availability?.modelRelay === 'offline' ? 'is-warning' : undefined}>{relayLabel ?? '状态未知'}</dd></div>
        </>}
      </dl>
      {queueSummary && <p className="system-connection">{queueSummary}</p>}
      <FastPathFunnel snapshot={state.snapshot} onOpen={() => setSuppressedOpen(true)} />
      {hasActiveQueue ? <>
        {proposals.length > 0 && <section className="system-queue" aria-label="待审批">
          <h2><ShieldAlert size={13} />待审批 <span className="mono muted">{proposals.length}</span></h2>
          {proposals.map(item => <button type="button" key={item.id} onClick={() => onLocate({ threadId: item.id, proposalId: item.pendingApproval?.id })}>
            <span className="system-row-copy"><strong>{userFacingText(item.pendingApproval?.title ?? '', '工作负载变更')}</strong>
              <code title={incidentResource(item)}>{incidentResource(item)}</code></span>
          </button>)}
        </section>}
        {needsAttention.length > 0 && <section className="system-queue" aria-label="需关注的任务">
          <h2><CircleAlert size={13} />需关注 <span className="mono muted">{needsAttention.length}</span></h2>
          {needsAttention.slice(0, 5).map(({ thread: item, status }) => <button type="button" key={item.id} onClick={() => onLocate({ threadId: item.id })}>
            <span className="system-row-copy"><strong title={incidentTitle(item)}>{incidentTitle(item)}</strong>
              <small>{threadStatusPresentation[status].label} · {incidentResource(item)}</small></span>
          </button>)}
        </section>}
        {alerts.length > 0 && <section className="system-queue system-alerts" aria-label="活跃告警">
          <h2><Bell size={13} />活跃告警 <span className="mono muted">{alerts.length}</span></h2>
          {alerts.map(item => <button type="button" key={item.id} onClick={() => onLocate({ threadId: item.id })}>
            <CircleAlert size={12} color={item.severity === 'critical' ? 'var(--danger)' : 'var(--warning)'} />
            <span className="system-row-copy"><strong title={incidentTitle(item)}>{incidentTitle(item)}</strong>
              <code title={incidentResource(item)}>{incidentResource(item)}</code></span>
          </button>)}
        </section>}
      </> : (
        <p className="system-idle-note">暂无待审提案与活跃告警</p>
      )}
      {hasClusterPanel && (
        <K3sInspector
          embedded
          thread={thread}
          tab={resourceTab}
          onTab={onResourceTab!}
          onClearScope={onClearScope!}
          onOpenCluster={onOpenCluster!}
          onOpenLogs={onOpenLogs!}
        />
      )}
    </div>
    {suppressedOpen && <SuppressedAlertsDialog alerts={state.snapshot.suppressedAlerts} onClose={() => setSuppressedOpen(false)} />}
  </>;
}
