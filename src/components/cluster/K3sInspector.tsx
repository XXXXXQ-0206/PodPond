import { Boxes, ExternalLink, ScrollText } from 'lucide-react';
import { useConsole } from '../../state/ConsoleContext';
import type { PodStatus, Thread } from '../../types/domain';
import { isPodReady, podStatusLabel } from '../../types/pod';
import { displayNamespace, hideSessionIds, incidentResource, incidentTitle, podDisplayName, userFacingText } from '../../types/presentation';
import { K8sEventsFeed } from './K8sEventsFeed';
import { MetricsCharts } from './MetricsCharts';

import { resourceTabs, threadEvents, threadPods, type ResourceScope, type ResourceTab } from './resourceScope';

export function K3sInspector({ thread, tab, onTab, onClearScope, onOpenCluster, onOpenLogs, embedded = false }: {
  thread?: Thread;
  tab: ResourceTab;
  onTab: (tab: ResourceTab) => void;
  onClearScope: () => void;
  onOpenCluster: (scope: ResourceScope, tab: ResourceTab) => void;
  onOpenLogs: (pod: PodStatus) => void;
  embedded?: boolean;
}) {
  const { state: { snapshot, metrics } } = useConsole();
  const rawNamespace = thread?.namespace ?? snapshot.pods[0]?.namespace ?? 'demo-app';
  const namespace = displayNamespace(rawNamespace);
  const pods = threadPods(snapshot.pods, thread);
  const events = threadEvents(snapshot.events, pods, thread);
  const metricThreads = snapshot.threads.filter(
    item => !item.diagnostic && displayNamespace(item.namespace) === namespace,
  );

  const scopeAndTabs = <>
    <div className="inspector-scope">
      <code title={thread ? incidentResource(thread) : namespace}>{thread ? incidentResource(thread) : namespace}</code>
      {thread && <button type="button" className="spill-button" onClick={onClearScope}>全命名空间</button>}
    </div>
    <div className="tab-row" role="tablist" aria-label="K3s 检视器">
      {resourceTabs.map(({ id, label, icon: Icon }) => <button key={id} type="button" role="tab" id={'inspect-tab-' + id}
        aria-selected={tab === id} aria-controls="agent-resource-content" className={'tab-button ' + (tab === id ? 'active' : '')}
        onClick={() => onTab(id)}><Icon size={12} />{label}</button>)}
    </div>
    <div className={embedded ? 'system-k3s-content' : 'inspector-content'} id="agent-resource-content" role="tabpanel" aria-labelledby={'inspect-tab-' + tab}>
      {tab === 'pods' && (pods.length ? pods.map(pod => {
        const name = podDisplayName(pod, snapshot.pods);
        return <div className="resource-pod" key={pod.name}>
          <div className="resource-pod-header"><span>{name}</span>
            <button type="button" className="icon-button router-link-icon" title="容器日志" aria-label={`查看 ${name} 日志`}
              onClick={() => onOpenLogs(pod)}><ScrollText size={12} /></button>
          </div>
          <div className="resource-pod-meta"><span className={isPodReady(pod) ? 'resource-ready' : 'resource-warning'}>{pod.ready} · {podStatusLabel(pod.status)}</span>
            <span>重启 {pod.restarts}</span><code title={hideSessionIds(pod.image)}>{hideSessionIds(pod.image)}</code></div>
        </div>;
      }) : <p className="resource-empty">当前范围没有运行实例</p>)}
      {tab === 'events' && (events.length ? <K8sEventsFeed events={events} /> : <p className="resource-empty">当前范围没有集群事件</p>)}
      {tab === 'metrics' && (thread ? <MetricsCharts thread={thread} samples={metrics[thread.id]} compact /> : metricThreads.length ?
        metricThreads.map(item => <section className="resource-series" key={item.id}>
          <span>{userFacingText(item.target)} · {incidentTitle(item)}</span><MetricsCharts thread={item} samples={metrics[item.id]} compact />
        </section>) : <p className="resource-empty">暂无任务指标</p>)}
    </div>
  </>;

  if (embedded) {
    return <section className="system-queue system-k3s" aria-label="K3s 资源">
      <h2>
        <Boxes size={13} />K3s 资源
        <button type="button" className="icon-button system-k3s-open" title="在集群中打开" aria-label="在集群中打开"
          onClick={() => onOpenCluster({ threadId: thread?.id }, tab)}><ExternalLink size={12} /></button>
      </h2>
      {scopeAndTabs}
    </section>;
  }

  return <>
    <header className="pane-heading">
      <span className="trace-role"><Boxes size={14} />K3s 资源检视器</span>
      <button type="button" className="icon-button router-link-icon" title="在集群中打开" aria-label="在集群中打开"
        onClick={() => onOpenCluster({ threadId: thread?.id }, tab)}><ExternalLink size={13} /></button>
    </header>
    {scopeAndTabs}
  </>;
}
