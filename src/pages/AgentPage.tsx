import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Network, X } from 'lucide-react';
import { useConsole } from '../state/ConsoleContext';
import type { PodStatus, SessionHistory } from '../types/domain';
import { agentDisplayName, assignedWorkerName, createWorkerNames, incidentTitle, userFacingText } from '../types/presentation';
import type { ResourceScope, ResourceTab } from '../components/cluster/resourceScope';
import { ThreadList } from '../components/incidents/ThreadList';
import { SpillLogDrawer } from '../components/incidents/SpillLogDrawer';
import { RouterConversation, type RouterLocation } from '../components/agent/RouterConversation';
import { SystemMonitor } from '../components/agent/SystemMonitor';
import { WorkerConversation } from '../components/agent/WorkerConversation';
import '../styles/agent.css';

interface Props {
  location: RouterLocation | null;
  onOpenIncident: (id: string) => void;
  onOpenSession: (history: SessionHistory) => void;
  onOpenCluster: (scope: ResourceScope, tab: ResourceTab) => void;
  onOpenPodLogs: (pod: PodStatus) => void;
  onOpenTool: (name: string) => void;
}

interface AgentTab {
  key: string;
  threadId: string;
  agentId?: string;
}

const DEFAULT_LEFT_WIDTH = 280;
const DEFAULT_RIGHT_WIDTH = 372;
const MIN_LEFT_WIDTH = 220;
const MAX_LEFT_WIDTH = 480;
const MIN_RIGHT_WIDTH = 260;
const MAX_RIGHT_WIDTH = 640;
const MIN_CENTER_WIDTH = 340;
const COLUMN_WIDTHS_KEY = 'podpond.agentColumnWidths.v1';

function clampColumnWidths(
  next: { left: number; right: number },
  totalWidth?: number,
): { left: number; right: number } {
  const usableTotal = totalWidth && totalWidth > 0 ? totalWidth : 1280;
  const maxLeftAllowed = Math.max(MIN_LEFT_WIDTH, Math.min(MAX_LEFT_WIDTH, usableTotal - MIN_RIGHT_WIDTH - MIN_CENTER_WIDTH));
  const left = Math.round(Math.max(MIN_LEFT_WIDTH, Math.min(maxLeftAllowed, next.left)));
  const maxRightAllowed = Math.max(MIN_RIGHT_WIDTH, Math.min(MAX_RIGHT_WIDTH, usableTotal - left - MIN_CENTER_WIDTH));
  const right = Math.round(Math.max(MIN_RIGHT_WIDTH, Math.min(maxRightAllowed, next.right)));
  return { left, right };
}

export function AgentPage({ location, onOpenIncident, onOpenSession, onOpenCluster, onOpenPodLogs, onOpenTool }: Props) {
  const { state, api, isMock, controlPlane } = useConsole();
  const { threads } = state.snapshot;
  const names = useMemo(() => createWorkerNames(threads), [threads]);
  const workspaceRef = useRef<HTMLElement>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const contextKey = `${isMock ? 'mock' : (controlPlane?.config?.apiUrl ?? 'rest')}::${controlPlane?.session?.subject ?? ''}`;
  const prevContextRef = useRef<{ api: typeof api; key: string }>({ api, key: contextKey });
  const tabsStorageKey = 'podpond.agentTabs.v1';
  const resTabStorageKey = 'podpond.agentResourceTab.v1';
  const treeViewStorageKey = 'podpond.agentTreeView.v1';
  const [columnWidths, setColumnWidths] = useState<{ left: number; right: number }>(() => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COLUMN_WIDTHS_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed.left === 'number' && typeof parsed.right === 'number') {
        return clampColumnWidths({ left: parsed.left, right: parsed.right });
      }
    } catch { /* ignore */ }
    return { left: DEFAULT_LEFT_WIDTH, right: DEFAULT_RIGHT_WIDTH };
  });
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);
  const [treeView, setTreeView] = useState<'graph' | 'tree'>(() => {
    try {
      const saved = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(treeViewStorageKey) : null;
      return saved === 'tree' || saved === 'graph' ? saved : 'graph';
    } catch { return 'graph'; }
  });
  const [tabs, setTabs] = useState<AgentTab[]>(() => {
    try {
      const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(tabsStorageKey) : null;
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((item): item is AgentTab => Boolean(item && typeof item.key === 'string' && typeof item.threadId === 'string'))
        : [];
    } catch { return []; }
  });
  const [selection, setSelection] = useState<{ active: string; forLocation: RouterLocation | null }>({ active: '', forLocation: null });
  const [scopeOverride, setScope] = useState<{ id: string; forLocation: RouterLocation | null }>({ id: '', forLocation: null });
  const [internalLocation, setLocation] = useState<{ value: RouterLocation; forLocation: RouterLocation | null } | null>(null);
  const [resourceTab, setResourceTab] = useState<ResourceTab>(() => {
    try {
      const saved = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(resTabStorageKey) : null;
      return saved === 'pods' || saved === 'events' || saved === 'metrics' ? saved : 'pods';
    } catch { return 'pods'; }
  });
  useEffect(() => {
    try { sessionStorage.setItem(tabsStorageKey, JSON.stringify(tabs)); } catch { /* ignore */ }
  }, [tabs]);
  useEffect(() => {
    try { sessionStorage.setItem(resTabStorageKey, resourceTab); } catch { /* ignore */ }
  }, [resourceTab]);
  useEffect(() => {
    try { sessionStorage.setItem(treeViewStorageKey, treeView); } catch { /* ignore */ }
  }, [treeView]);
  useEffect(() => {
    try { localStorage.setItem(COLUMN_WIDTHS_KEY, JSON.stringify(columnWidths)); } catch { /* ignore */ }
  }, [columnWidths]);

  useEffect(() => () => {
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
  }, []);

  function updateColumnWidth(
    side: 'left' | 'right',
    targetWidth: number,
    totalWidth = workspaceRef.current?.clientWidth || window.innerWidth,
  ) {
    setColumnWidths(prev => clampColumnWidths(
      side === 'left' ? { left: targetWidth, right: prev.right } : { left: prev.left, right: targetWidth },
      totalWidth,
    ));
  }

  function startColumnResize(side: 'left' | 'right', event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeCleanupRef.current?.();
    const startX = event.clientX;
    const origin = columnWidths;
    const totalWidth = workspaceRef.current?.clientWidth || window.innerWidth;
    setResizingSide(side);

    function handleMove(moveEvent: PointerEvent) {
      const dx = moveEvent.clientX - startX;
      const targetWidth = side === 'left' ? origin.left + dx : origin.right - dx;
      setColumnWidths(clampColumnWidths(
        side === 'left' ? { left: targetWidth, right: origin.right } : { left: origin.left, right: targetWidth },
        totalWidth,
      ));
    }

    function cleanupListeners() {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      if (resizeCleanupRef.current === cleanupListeners) {
        resizeCleanupRef.current = null;
      }
    }

    function handleUp() {
      setResizingSide(null);
      cleanupListeners();
    }

    resizeCleanupRef.current = cleanupListeners;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  }

  function stepColumnResize(side: 'left' | 'right', event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home') return;
    event.preventDefault();
    if (event.key === 'Home') {
      resetColumnWidth(side);
      return;
    }
    const delta = event.key === 'ArrowRight' ? 16 : -16;
    const current = side === 'left' ? columnWidths.left : columnWidths.right;
    updateColumnWidth(side, side === 'left' ? current + delta : current - delta);
  }

  function resetColumnWidth(side: 'left' | 'right') {
    updateColumnWidth(side, side === 'left' ? DEFAULT_LEFT_WIDTH : DEFAULT_RIGHT_WIDTH);
  }
  type Pane = 'system' | 'conversation' | 'context';
  const [paneSelection, setPaneSelection] = useState<{ pane: Pane; forLocation: RouterLocation | null }>({ pane: 'conversation', forLocation: null });
  const narrowPane = paneSelection.forLocation === location ? paneSelection.pane : 'conversation';
  function setNarrowPane(pane: Pane) { setPaneSelection({ pane, forLocation: location }); }
  const [spillRef, setSpillRef] = useState('');
  useEffect(() => {
    const prev = prevContextRef.current;
    if (prev.api === api && prev.key === contextKey) return;
    prevContextRef.current = { api, key: contextKey };
    setTabs([]);
    try { sessionStorage.removeItem(tabsStorageKey); } catch { /* ignore */ }
    setSelection({ active: '', forLocation: null });
    setScope({ id: '', forLocation: null });
    setLocation(null);
    setSpillRef('');
  }, [api, contextKey]);
  const active = selection.forLocation === location ? selection.active : '';
  const target = internalLocation?.forLocation === location ? internalLocation.value : location;
  const scopeId = scopeOverride.forLocation === location ? scopeOverride.id : target?.threadId;
  const scope = threads.find(thread => thread.id === scopeId);
  const activeTab = tabs.find(tab => tab.key === active);
  const workerThread = activeTab ? threads.find(thread => thread.id === activeTab.threadId) : undefined;
  const selectedAgent = activeTab?.agentId
    ? workerThread?.agentTeam?.find(agent => agent.id === activeTab.agentId) : undefined;

  function openWorker(threadId: string) {
    const thread = threads.find(item => item.id === threadId);
    if (!thread) return;
    setTabs(previous => previous.some(tab => tab.key === threadId) ? previous : [...previous, { key: threadId, threadId }]);
    setSelection({ active: threadId, forLocation: location });
    setScope({ id: thread.id, forLocation: location });
    setNarrowPane('conversation');
  }

  function openAgent(threadId: string, agentId: string) {
    const thread = threads.find(item => item.id === threadId);
    if (!thread?.agentTeam?.some(agent => agent.id === agentId)) return;
    const key = `${threadId}::${agentId}`;
    setTabs(previous => previous.some(tab => tab.key === key) ? previous : [...previous, { key, threadId, agentId }]);
    setSelection({ active: key, forLocation: location });
    setScope({ id: threadId, forLocation: location });
    setNarrowPane('conversation');
  }

  function locate(value: RouterLocation) {
    setSelection({ active: '', forLocation: location });
    setLocation({ value, forLocation: location });
    setScope({ id: value.threadId, forLocation: location });
    setNarrowPane('conversation');
  }

  const teamProps = {
    threads,
    selectedId: workerThread?.id ?? scope?.id ?? '',
    selectedAgentId: selectedAgent?.id,
    onSelect: openWorker,
    onSelectAgent: openAgent,
    workerNames: names,
  };

  const workspaceStyle = {
    '--agent-left-w': `${columnWidths.left}px`,
    '--agent-right-w': `${columnWidths.right}px`,
  } as CSSProperties;

  return <main
    ref={workspaceRef}
    className="agent-workspace"
    data-narrow-pane={narrowPane}
    data-resizing={resizingSide ?? undefined}
    style={workspaceStyle}
  >
    <div className="agent-narrow-menu" aria-label="工作台分区">
      {([['system', '系统与资源'], ['conversation', 'Agent 对话'], ['context', '子智能体树']] as const).map(([id, label]) =>
        <button key={id} className={'tab-button ' + (narrowPane === id ? 'active' : '')} aria-pressed={narrowPane === id} onClick={() => setNarrowPane(id)}>{label}</button>)}
    </div>
    <aside className="agent-monitor" aria-label="系统与 K3s 集群">
      <SystemMonitor
        onLocate={locate}
        thread={scope}
        resourceTab={resourceTab}
        onResourceTab={setResourceTab}
        onClearScope={() => setScope({ id: '', forLocation: location })}
        onOpenCluster={onOpenCluster}
        onOpenLogs={onOpenPodLogs}
      />
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="调整左侧栏宽度"
        aria-valuemin={MIN_LEFT_WIDTH}
        aria-valuemax={MAX_LEFT_WIDTH}
        aria-valuenow={columnWidths.left}
        className={'agent-resizer is-left' + (resizingSide === 'left' ? ' is-active' : '')}
        title="拖动调整左栏宽度，双击恢复默认"
        onPointerDown={event => startColumnResize('left', event)}
        onKeyDown={event => stepColumnResize('left', event)}
        onDoubleClick={() => resetColumnWidth('left')}
      />
    </aside>
    <section className="agent-main" aria-label="Agent 对话">
      <div className="agent-tabs" aria-label="Router 和 Worker 会话">
        <button type="button" className={'agent-router-tab ' + (!workerThread ? 'is-current' : '')} aria-pressed={!workerThread}
          onClick={() => { setSelection({ active: '', forLocation: location }); setScope({ id: '', forLocation: location }); }}>
          <Network size={14} />Router<span className="status-dot" />
        </button>
        {tabs.map(tab => {
          const thread = threads.find(item => item.id === tab.threadId);
          if (!thread) return null;
          const selectedAgent = tab.agentId ? thread.agentTeam?.find(agent => agent.id === tab.agentId) : undefined;
          const title = incidentTitle(thread);
          const label = selectedAgent ? agentDisplayName(selectedAgent.role) : `${assignedWorkerName(thread, names)} · ${title}`;
          return <div key={tab.key} className={'agent-worker-tab ' + (active === tab.key ? 'is-current' : '')}>
            <button className="agent-worker-select" type="button"
              title={`${label} · ${userFacingText(thread.target)}`} aria-pressed={active === tab.key}
              onClick={() => selectedAgent ? openAgent(thread.id, selectedAgent.id) : openWorker(thread.id)}>
              <span>{label}</span>{(selectedAgent?.status === 'running' || thread.pendingApproval) && <span className="status-dot warning-dot" />}
            </button>
            <button className="icon-button agent-tab-close" title={'关闭 ' + label + ' 标签'} aria-label={'关闭 ' + label + ' 标签'} onClick={() => {
              setTabs(previous => previous.filter(item => item.key !== tab.key));
              if (active === tab.key) {
                setSelection({ active: '', forLocation: location });
                setScope({ id: '', forLocation: location });
              }
            }}><X size={12} /></button>
          </div>;
        })}
      </div>
      <div className="agent-router-panel" hidden={Boolean(workerThread)}>
        <RouterConversation location={target} scope={scope} onScope={threadId => setScope({ id: threadId, forLocation: location })}
          onOpenWorker={openWorker} onOpenIncident={onOpenIncident} onOpenSession={onOpenSession} workerNames={names} />
      </div>
      {workerThread && <WorkerConversation key={workerThread.id} thread={workerThread}
        assignments={threads.filter(thread => thread.workerId === workerThread.workerId)} workerNames={names} onSelect={openWorker}
        selectedAgent={selectedAgent}
        onOpenSpill={setSpillRef} onOpenIncident={onOpenIncident} onOpenTool={onOpenTool} onLocate={locate} />}
    </section>
    <aside className="agent-context" aria-label={treeView === 'graph' ? '子智能体树' : 'Worktree 任务列表'}>
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="调整右侧栏宽度"
        aria-valuemin={MIN_RIGHT_WIDTH}
        aria-valuemax={MAX_RIGHT_WIDTH}
        aria-valuenow={columnWidths.right}
        className={'agent-resizer is-right' + (resizingSide === 'right' ? ' is-active' : '')}
        title="拖动调整右栏宽度，双击恢复默认"
        onPointerDown={event => startColumnResize('right', event)}
        onKeyDown={event => stepColumnResize('right', event)}
        onDoubleClick={() => resetColumnWidth('right')}
      />
      <section className="agent-worktree agent-team-graph" aria-label={treeView === 'graph' ? '子智能体树' : 'Worktree 任务列表'}>
        <ThreadList view={treeView} onViewChange={setTreeView} {...teamProps} />
      </section>
    </aside>
    {spillRef && <SpillLogDrawer key={spillRef} refId={spillRef} api={api} onClose={() => setSpillRef('')} />}
  </main>;
}
