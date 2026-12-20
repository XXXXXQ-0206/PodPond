import { Component, useState, type ReactNode } from 'react';
import type { PodStatus, SessionHistory } from './types/domain';
import { ConsoleProvider } from './state/ConsoleProvider';
import { useConsole } from './state/ConsoleContext';
import { AppPage, SidebarNavigation } from './components/shell/SidebarNavigation';
import { TopStatusBar } from './components/shell/TopStatusBar';
import { PodLogDialog } from './components/cluster/PodLogDialog';
import { EventsPage } from './pages/EventsPage';
import { WorkloadsPage } from './pages/WorkloadsPage';
import { AuditWatchdogPage } from './pages/AuditWatchdogPage';
import { BenchmarkPage } from './pages/BenchmarkPage';
import { SettingsPage } from './pages/SettingsPage';
import { InspectOverlay } from './components/settings/InspectOverlay';
import { AgentPage } from './pages/AgentPage';
import { ToolsPage } from './pages/ToolsPage';
import type { RouterLocation } from './components/agent/RouterConversation';
import type { ResourceScope, ResourceTab } from './components/cluster/resourceScope';

function ConsoleApplication() {
  const { api, page, setPage, state, selectThread } = useConsole();
  const [selectedPod, setSelectedPod] = useState<PodStatus | null>(null);
  const [routerLocation, setRouterLocation] = useState<RouterLocation | null>(null);
  const [clusterLocation, setClusterLocation] = useState<{ scope: ResourceScope; tab: ResourceTab }>({ scope: {}, tab: 'pods' });
  const [selectedTool, setSelectedTool] = useState<string>();
  const [sessionHistory, setSessionHistory] = useState<{ api: typeof api; data: SessionHistory }>();

  function openIncident(id: string) {
    setSessionHistory(undefined);
    let thread = state.snapshot.threads.find(item => item.id === id);
    const seen = new Set<string>();
    while (thread?.parentThreadId && !seen.has(thread.id)) {
      seen.add(thread.id);
      const parent = state.snapshot.threads.find(item => item.id === thread?.parentThreadId);
      if (!parent) break;
      thread = parent;
    }
    selectThread(thread?.id ?? id);
    setPage('events');
  }
  function openSession(history: SessionHistory) {
    selectThread(history.thread.id);
    setSessionHistory({ api, data: history });
    setPage('events');
  }
  function openApproval(threadId: string, proposalId?: string) {
    setRouterLocation({ threadId, proposalId });
    setPage('agent');
  }
  function openCluster(scope: ResourceScope, tab: ResourceTab) {
    setClusterLocation({ scope, tab });
    setPage('workloads');
  }
  function openTool(name: string) { setSelectedTool(name); setPage('tools'); }

  return <div className="app-shell">
    <TopStatusBar />
    <div className="app-body"><SidebarNavigation page={page} setPage={setPage} /><AppPage page={page}>
      <div className="agent-host" hidden={page !== 'agent'}><AgentPage location={routerLocation} onOpenIncident={openIncident}
        onOpenSession={openSession} onOpenCluster={openCluster} onOpenTool={openTool} onOpenPodLogs={setSelectedPod} /></div>
      {page === 'events' && <EventsPage history={sessionHistory?.api === api ? sessionHistory.data : undefined}
        onCloseHistory={() => setSessionHistory(undefined)} onOpenApproval={openApproval} onOpenTool={openTool} />}
      {page === 'workloads' && <WorkloadsPage onOpenPodLogs={setSelectedPod} initialScope={clusterLocation.scope} initialTab={clusterLocation.tab} />}
      {page === 'tools' && <ToolsPage selectedTool={selectedTool} onOpenIncident={openIncident} />}
      {page === 'audit' && <AuditWatchdogPage onOpenApproval={openApproval} />}
      {page === 'benchmark' && <BenchmarkPage />}
      {page === 'settings' && <SettingsPage />}
    </AppPage></div>
    {selectedPod && <PodLogDialog pod={selectedPod} onClose={() => setSelectedPod(null)} />}
    <InspectOverlay />
  </div>;
}

export class ConsoleErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="app-shell" role="alert" style={{ padding: 32, display: 'grid', placeItems: 'center' }}>
          <section className="panel" style={{ maxWidth: 480, width: '100%' }}>
            <header className="panel-head"><span className="panel-title">界面渲染发生异常</span></header>
            <div className="panel-body">
              <p className="muted">控制台遇到未预期的渲染错误，已阻断崩溃扩散。你可以尝试恢复视图或重新加载控制台。</p>
              <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                <button type="button" className="toolbar-button primary" onClick={() => this.setState({ error: null })}>重试恢复</button>
                <button type="button" className="toolbar-button secondary" onClick={() => window.location.reload()}>重新加载</button>
              </div>
            </div>
          </section>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <ConsoleErrorBoundary>
      <ConsoleProvider><ConsoleApplication /></ConsoleProvider>
    </ConsoleErrorBoundary>
  );
}
