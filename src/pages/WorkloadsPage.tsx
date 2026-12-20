import { useEffect, useState } from 'react';
import { Activity, Boxes, Container, Server } from 'lucide-react';
import { useConsole } from '../state/ConsoleContext';
import { PodTable } from '../components/cluster/PodTable';
import { K8sEventsFeed } from '../components/cluster/K8sEventsFeed';
import type { PodStatus } from '../types/domain';
import { isPodReady } from '../types/pod';
import { hideSessionIds, displayNamespace, incidentOption, incidentResource, incidentTitle } from '../types/presentation';
import { MetricsCharts } from '../components/cluster/MetricsCharts';
import { refersToPodOrDeployment, resourceTabs, threadEvents, threadPods, type ResourceScope, type ResourceTab } from '../components/cluster/resourceScope';

const WORKLOADS_UI_STORAGE_KEY = 'podpond.workloadsUi.v1';

type SavedWorkloadsUi = {
  selectedDeployment?: string;
  tab?: ResourceTab;
  metricThreadId?: string;
};

function readSavedWorkloadsUi(): SavedWorkloadsUi | null {
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(WORKLOADS_UI_STORAGE_KEY) : null;
    return raw ? JSON.parse(raw) as SavedWorkloadsUi : null;
  } catch { return null; }
}

export function WorkloadsPage({ onOpenPodLogs, initialScope, initialTab }: {
  onOpenPodLogs: (pod: PodStatus) => void;
  initialScope: ResourceScope;
  initialTab: ResourceTab;
}) {
  const { state, isMock, connection } = useConsole();
  const [savedUi] = useState(readSavedWorkloadsUi);
  const [selectedDeployment, setSelectedDeployment] = useState(() => initialScope.threadId ? '' : (savedUi?.selectedDeployment ?? ''));
  const [useIncidentScope, setUseIncidentScope] = useState(Boolean(initialScope.threadId));
  const linkedThread = state.snapshot.threads.find(thread => thread.id === initialScope.threadId);
  const scopedThread = useIncidentScope ? linkedThread : undefined;
  const activeDeployment = scopedThread ? '' : selectedDeployment;
  const [tab, setTab] = useState<ResourceTab>(() => initialScope.threadId ? initialTab : (savedUi?.tab ?? initialTab));
  const [metricThreadId, setMetricThreadId] = useState(() => initialScope.threadId ?? savedUi?.metricThreadId ?? '');
  useEffect(() => {
    if (!initialScope.threadId) return;
    setSelectedDeployment('');
    setUseIncidentScope(true);
    setTab(initialTab);
    setMetricThreadId(initialScope.threadId);
  }, [initialScope.threadId, initialTab]);
  useEffect(() => {
    try {
      sessionStorage.setItem(WORKLOADS_UI_STORAGE_KEY, JSON.stringify({ selectedDeployment, tab, metricThreadId }));
    } catch { /* ignore storage quota errors */ }
  }, [selectedDeployment, tab, metricThreadId]);
  const deployments = [...new Set(state.snapshot.pods.map((pod) => pod.deployment))];
  const pods = threadPods(state.snapshot.pods, scopedThread).filter(pod => !activeDeployment || pod.deployment === activeDeployment);
  const events = threadEvents(state.snapshot.events, pods, scopedThread).filter(event => !activeDeployment ||
    refersToPodOrDeployment(event, pods) ||
    state.snapshot.threads.some(thread => thread.id === event.threadId && thread.target === activeDeployment));
  const metricThreads = scopedThread ? [scopedThread] : state.snapshot.threads.filter(thread => (thread.metricsProfile.cpuSeries.length || state.metrics[thread.id]?.length) &&
    (!activeDeployment || thread.target === activeDeployment));
  const metricThread = metricThreads.find(thread => thread.id === metricThreadId) ?? metricThreads[0];
  const running = state.snapshot.pods.filter(isPodReady).length;
  const clusterNamespace = displayNamespace(state.snapshot.pods[0]?.namespace);
  function selectDeployment(deployment: string) {
    setUseIncidentScope(false);
    setSelectedDeployment(deployment);
  }

  return <>
    <div className="page-header"><div><h1 className="page-title">集群</h1><div className="page-subtitle">K3s · {clusterNamespace}</div></div><span className="grow" /><span className={'badge ' + (connection === 'connected' ? 'healthy' : 'warning')}>{isMock ? '本地模拟' : '集群'} · {connection === 'connected' ? '在线' : '等待连接'}</span></div>
    <div className="page-scroll workload-scroll">
      <div className="content-grid four">
        <div className="panel"><div className="panel-body"><div className="stat-label"><Server size={12} /> 工作负载</div><div className="stat-value">{deployments.length}</div></div></div>
        <div className="panel"><div className="panel-body"><div className="stat-label"><Boxes size={12} /> 运行实例</div><div className="stat-value">{state.snapshot.pods.length}</div></div></div>
        <div className="panel"><div className="panel-body"><div className="stat-label"><Activity size={12} /> 就绪实例</div><div className="stat-value" style={{ color: 'var(--success)' }}>{running}/{state.snapshot.pods.length}</div></div></div>
        <div className="panel"><div className="panel-body"><div className="stat-label"><Container size={12} /> 命名空间</div><div className="stat-value" style={{ fontSize: 17 }}>{clusterNamespace}</div></div></div>
      </div>
      <div className="workload-content content-grid two cluster-content">
        <section className="panel"><header className="panel-head"><span className="panel-title">工作负载</span></header><div className="deployment-list">
          {linkedThread && <button className={'deployment-row ' + (scopedThread ? 'active' : '')} aria-pressed={Boolean(scopedThread)}
            onClick={() => { setSelectedDeployment(''); setUseIncidentScope(true); }}>
            <span className="deployment-icon"><Activity size={14} /></span><span className="deployment-info"><strong>{incidentTitle(linkedThread)}</strong><small>{incidentResource(linkedThread)}</small></span>
          </button>}
          <button className={'deployment-row ' + (!activeDeployment && !scopedThread ? 'active' : '')} aria-pressed={!activeDeployment && !scopedThread} onClick={() => selectDeployment('')}>
            <span className="deployment-icon"><Container size={14} /></span><span className="deployment-info">全部工作负载</span>
          </button>
          {deployments.map((deployment) => {
            const replicas = state.snapshot.pods.filter(pod => pod.deployment === deployment);
            const ready = replicas.filter(isPodReady).length;
            return <button key={deployment} className={'deployment-row ' + (activeDeployment === deployment ? 'active' : '')} aria-pressed={activeDeployment === deployment} onClick={() => selectDeployment(deployment)}>
              <span className="deployment-icon"><Boxes size={14} /></span>
              <span className="deployment-info"><code>{hideSessionIds(deployment)}</code></span>
              <span className={'badge ' + (ready === replicas.length ? 'healthy' : 'warning')}>{ready}/{replicas.length} 就绪</span>
            </button>;
          })}
        </div></section>
        <section className="panel cluster-resources">
          <header className="panel-head"><span className="panel-title">资源</span><code className="muted">{scopedThread ? incidentResource(scopedThread) : hideSessionIds(activeDeployment || clusterNamespace)}</code></header>
          <div className="tab-row" role="tablist" aria-label="集群资源">
            {resourceTabs.map(({ id, label, icon: Icon }) => <button type="button" key={id} id={'cluster-tab-' + id} role="tab"
              aria-controls="cluster-resources" aria-selected={tab === id} className={'tab-button ' + (tab === id ? 'active' : '')}
              onClick={() => setTab(id)}><Icon size={13} />{label}</button>)}
          </div>
          <div id="cluster-resources" role="tabpanel" aria-labelledby={'cluster-tab-' + tab}>
            {tab === 'pods' && (pods.length ? <PodTable pods={pods} onOpenLogs={onOpenPodLogs} /> : <p className="panel-body muted">当前范围没有运行实例</p>)}
            {tab === 'events' && <div className="panel-body">{events.length ? <K8sEventsFeed events={events} /> : <p className="muted">暂无集群事件</p>}</div>}
            {tab === 'metrics' && <div className="panel-body cluster-metrics">
              {metricThread ? <>
                <label>指标来源 <select value={metricThread.id} onChange={event => setMetricThreadId(event.target.value)}>
                  {metricThreads.map(thread => <option key={thread.id} value={thread.id}>{incidentOption(thread)}</option>)}
                </select></label>
                <MetricsCharts thread={metricThread} samples={state.metrics[metricThread.id]} />
              </> : <p className="muted">当前范围暂无任务指标</p>}
            </div>}
          </div>
        </section>
      </div>
    </div>
  </>;
}
