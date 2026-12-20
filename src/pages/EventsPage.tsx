import { Archive, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AgentTrace } from '../components/incidents/AgentTrace';
import { PostMortemPanel } from '../components/incidents/PostMortemPanel';
import { SpillLogDrawer } from '../components/incidents/SpillLogDrawer';
import { IncidentStatus } from '../components/incidents/IncidentStatus';
import { SessionHistoryMenu } from '../components/incidents/SessionHistoryMenu';
import { Button } from '../components/shared/Button';
import { MarkdownContent } from '../components/shared/MarkdownContent';
import { useConsole } from '../state/ConsoleContext';
import type { SessionHistory } from '../types/domain';
import { reportMarkdownForDisplay } from '../components/incidents/reportMarkdown';
import { assignedWorkerName, createWorkerNames, displayTimestamp, groupDisplayStatus, groupIncidents, incidentResource, incidentSearchText, incidentTitle, threadNeedsAttention, userFacingText } from '../types/presentation';
import './events-page.css';

type Pane = 'incidents' | 'trace' | 'report';
const panes: { id: Pane; title: string }[] = [
  { id: 'incidents', title: '故障列表' },
  { id: 'trace', title: '执行轨迹' },
  { id: 'report', title: '故障复盘' },
];

type Props = {
  onOpenApproval: (threadId: string, proposalId?: string) => void;
  onOpenTool?: (toolName: string) => void;
  history?: SessionHistory;
  onCloseHistory?: () => void;
};

export function EventsPage({ onOpenApproval, onOpenTool, history, onCloseHistory }: Props) {
  const { state, selectThread, api, isMock, availability } = useConsole();
  const [pane, setPane] = useState<Pane>('trace');
  const [spillRef, setSpillRef] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [copyFeedback, setCopyFeedback] = useState('');
  const { threads, routerTimeline } = state.snapshot;
  const historyThreads = useMemo(() => {
    const byId = new Map(threads.map(thread => [thread.id, thread]));
    if (history) {
      byId.set(history.thread.id, history.thread);
      for (const thread of history.relatedThreads) byId.set(thread.id, thread);
    }
    return Array.from(byId.values());
  }, [threads, history]);
  const workerNames = useMemo(() => createWorkerNames(historyThreads), [historyThreads]);
  const timeline = history?.routerTimeline ?? routerTimeline;
  const approvals = useMemo(() => timeline?.filter(item => item.kind === 'approval'), [timeline]);
  const incidents = useMemo(() => groupIncidents(historyThreads), [historyThreads]);
  const selectedId = history?.thread.id ?? state.selectedThreadId;
  const selected = incidents.find(entry => entry.tasks.some(task => task.id === selectedId)) ?? incidents[0];
  const focused = history ? groupIncidents([history.thread, ...history.relatedThreads])[0] : selected;
  const incident = focused?.root;
  const descendants = focused?.tasks.slice(1) ?? [];
  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => incidents.map(entry => ({ ...entry, displayStatus: groupDisplayStatus(entry.status, entry.tasks, availability) }))
    .filter(entry => (status === 'all' ||
      (status === 'active' && entry.status !== 'resolved') ||
      (status === 'attention' && threadNeedsAttention(entry.displayStatus)) ||
      (status === 'resolved' && entry.status === 'resolved' && !threadNeedsAttention(entry.displayStatus)) ||
      (status === 'pending_approval' && entry.status === 'pending_approval')) &&
      (!needle || entry.tasks.some(thread => incidentSearchText(thread, assignedWorkerName(thread, workerNames)).includes(needle)))), [incidents, availability, status, needle, workerNames]);

  return <>
    <div className="page-header">
      <div><h1 className="page-title">故障事件</h1><div className="page-subtitle">会话历史、执行轨迹与故障复盘</div></div>
      <span className="grow" />
      <span role="status" className="events-copy-feedback">{copyFeedback}</span>
      <span className="sample-note">{isMock ? '本地模拟数据' : '集群事件流'}</span>
    </div>
    <div className="pane-switcher" aria-label="故障事件分区">
      {panes.map(item => <button key={item.id} type="button" className={'tab-button ' + (pane === item.id ? 'active' : '')}
        aria-pressed={pane === item.id} onClick={() => setPane(item.id)}>{item.title}</button>)}
    </div>
    <main className="events-workspace" data-pane={pane}>
      <aside className="events-list" aria-label="故障列表">
        <div className="pane-heading"><span className="trace-role"><Archive size={14} />会话历史</span><span className="mono muted">{visible.length}</span></div>
        <label className="search-field"><Search size={14} /><input type="search" aria-label="搜索故障" placeholder="搜索故障或服务" value={query}
          onChange={event => setQuery(event.target.value)} />
          {query && <button type="button" className="icon-button events-clear" aria-label="清空搜索" title="清空搜索" onClick={() => setQuery('')}><X size={13} /></button>}
        </label>
        <select className="events-filter" aria-label="按故障状态筛选" value={status} onChange={event => setStatus(event.target.value)}>
          <option value="all">全部状态</option><option value="active">进行中</option><option value="pending_approval">待审批</option><option value="attention">需关注</option><option value="resolved">已完成</option>
        </select>
        <div className="pane-content">
          {visible.length === 0 && <div className="empty-state">{incidents.length ? '没有匹配的故障' : '暂无故障事件'}</div>}
          <ul className="events-rows">
            {visible.map(({ root: thread, displayStatus }) => <li className="events-entry" key={thread.id}>
              <button type="button" className={'events-row' + (selected?.root.id === thread.id ? ' selected' : '')}
                aria-current={selected?.root.id === thread.id ? 'true' : undefined}
                onClick={() => { onCloseHistory?.(); selectThread(thread.id); setPane('trace'); setCopyFeedback(''); }}>
                <span className="events-row-title"><strong title={incidentTitle(thread)}>{incidentTitle(thread)}</strong>
                  <IncidentStatus status={displayStatus} /></span>
                <span className="events-row-meta"><span title={incidentResource(thread)}><code>{incidentResource(thread)}</code></span>
                  <time>{displayTimestamp(thread.createdAt)}</time></span>
              </button>
              <SessionHistoryMenu sessionId={thread.id} onFeedback={setCopyFeedback} />
            </li>)}
          </ul>
        </div>
      </aside>
      <section className="events-trace" aria-label="执行轨迹">
        {history && <div className="events-history-heading">
          <span>正在回看 · {incidentTitle(history.thread)}</span>
          <span className="grow" />
          {history.thread.id !== selected?.root.id && <SessionHistoryMenu sessionId={history.thread.id} onFeedback={setCopyFeedback} />}
          <Button type="button" onClick={onCloseHistory}>返回实时记录</Button>
        </div>}
        {history && <HistoryConversation timeline={history.routerTimeline} />}
        <AgentTrace thread={incident} status={focused && groupDisplayStatus(focused.status, focused.tasks, availability)} relatedThreads={descendants} approvals={approvals} workerNames={workerNames} onOpenSpill={setSpillRef}
          onOpenApproval={onOpenApproval} onOpenTool={onOpenTool} />
      </section>
      <aside className="events-report" aria-label="故障复盘">
        <PostMortemPanel thread={incident} status={focused?.status} relatedThreads={descendants} workerNames={workerNames} onOpenApproval={onOpenApproval} />
      </aside>
    </main>
    {spillRef && <SpillLogDrawer key={spillRef} refId={spillRef} api={api} onClose={() => setSpillRef('')} />}
  </>;
}

function HistoryConversation({ timeline }: { timeline: SessionHistory['routerTimeline'] }) {
  const messages = timeline.filter(item => item.kind !== 'approval');
  if (!messages.length) return null;
  return <details className="events-history-conversation">
    <summary>Router 对话记录 ({messages.length})</summary>
    <ol>{messages.map(message => {
      const fromOperator = message.kind === 'message' && message.role === 'user';
      return <li key={message.id} className={fromOperator ? 'is-user' : 'is-assistant'}>
        <span>{fromOperator ? '值班人员' : 'Router'} · <time>{displayTimestamp(message.timestamp)}</time></span>
        <div className={fromOperator ? 'ag-prompt' : 'ag-turn'}>
          <div className={fromOperator ? 'ag-prompt__bubble' : 'ag-response'}>
            <MarkdownContent className="events-history-markdown" variant="compact"
              source={reportMarkdownForDisplay(userFacingText(message.text, fromOperator ? undefined : '已记录诊断活动。'))} />
          </div>
        </div>
      </li>;
    })}</ol>
  </details>;
}
