import { Bot, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDot, GitFork, ListTree, LoaderCircle, Network, Plus, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useConsole } from '../../state/ConsoleContext';
import type { AgentTeamMember, DiagnosticTask, Thread } from '../../types/domain';
import type { ToolInventory } from '../../types/tools';
import { agentDisplayName, assignedWorkerName, displayTimestamp, getThreadStatusPresentation, hideSessionIds, incidentResource, incidentTitle, observationLabels, threadDisplayStatus, threadNeedsAttention, userFacingText } from '../../types/presentation';
import { WorktreeGraph, type WorktreeGraphNode } from './WorktreeGraph';
import './worker-tree.css';

interface ThreadListProps {
  view: 'graph' | 'tree';
  onViewChange?: (view: 'graph' | 'tree') => void;
  threads: Thread[];
  selectedId: string;
  selectedAgentId?: string;
  onSelect: (id: string) => void;
  onSelectAgent?: (threadId: string, agentId: string) => void;
  workerNames: ReadonlyMap<string, string>;
}

const agentStates: Record<AgentTeamMember['status'], string> = {
  queued: '排队中', running: '执行中', completed: '已完成', failed: '执行失败',
};

function durationLabel(milliseconds: number) {
  const seconds = Math.max(0, milliseconds) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${Math.floor(seconds % 60)} 秒`;
}

function tokenLabel(tokens: number) {
  return tokens < 1000 ? `${tokens} tokens` : `${(tokens / 1000).toFixed(1)}k tokens`;
}

function agentText(value: string, agent: AgentTeamMember) {
  return hideSessionIds(userFacingText(value)).replaceAll(agent.id, '子智能体');
}

function visibleTeamMembers(members: readonly AgentTeamMember[], query: string): AgentTeamMember[] {
  if (!query) return [...members];
  const byRole = new Map(members.map(member => [member.role, member]));
  const visible = new Set<AgentTeamMember>();
  for (const member of members) {
    if (![agentDisplayName(member.role), agentStates[member.status], member.summary ?? '']
      .join(' ').toLocaleLowerCase().includes(query)) continue;
    let current: AgentTeamMember | undefined = member;
    while (current && !visible.has(current)) {
      visible.add(current);
      current = current.parentRole ? byRole.get(current.parentRole) : undefined;
    }
  }
  return members.filter(member => visible.has(member));
}

function taskLabel(thread: Thread) {
  if (thread.diagnostic && !thread.routerTurnThreadId) {
    const observation = `检查${observationLabels[thread.diagnostic.observation] ?? '工作负载'}`;
    return /\p{Script=Han}/u.test(thread.diagnostic.objective)
      ? userFacingText(thread.diagnostic.objective, observation)
      : observation;
  }
  return incidentTitle(thread);
}

function CreateChild({ parent, close, select }: { parent: Thread; close: () => void; select: (id: string) => void }) {
  const { api, state, isMock } = useConsole();
  const [inventory, setInventory] = useState<ToolInventory>();
  useEffect(() => {
    if (isMock || !api.listTools) return;
    let active = true;
    void api.listTools().then(tools => { if (active) setInventory(tools); }).catch(() => undefined);
    return () => { active = false; };
  }, [api, isMock]);
  const targets = useMemo(
    () => inventory?.targets ?? [...new Set(state.snapshot.pods.filter(p => p.namespace === parent.namespace).map(p => p.deployment))],
    [inventory?.targets, state.snapshot.pods, parent.namespace],
  );
  const [target, setTarget] = useState(() => (targets.includes(parent.target) ? parent.target : targets[0] ?? ''));
  useEffect(() => {
    if (!targets.length) return;
    setTarget(current => (current && targets.includes(current))
      ? current
      : (targets.includes(parent.target) ? parent.target : targets[0]));
  }, [targets, parent.target]);
  const [observation, setObservation] = useState<DiagnosticTask['observation']>('readiness');
  const [objective, setObjective] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !objective.trim() || !target) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.createDiagnosticTask(parent.id, { objective: objective.trim(), target, observation });
      select(result.threadId);
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '创建失败，请重试。');
      setBusy(false);
    }
  }
  return <form className="wt-form" onSubmit={submit}>
    <div className="wt-form-head"><strong>创建只读子任务</strong>
      <button type="button" aria-label="取消创建" className="wt-icon" disabled={busy} onClick={close}><X size={14} /></button></div>
    <small>父任务 {incidentTitle(parent)} · <code>{incidentResource(parent)}</code></small>
    <label>诊断目标<textarea rows={2} autoFocus maxLength={240} required value={objective}
      placeholder="例如：核对 Redis Pod 的就绪状态" onChange={e => setObjective(e.target.value)} /></label>
    <label>工作负载<select aria-label="子任务工作负载" value={target} onChange={e => setTarget(e.target.value)}>{targets.map(t => <option key={t}>{t}</option>)}</select></label>
    <label>只读工具<select aria-label="子任务只读工具" value={observation} onChange={e => setObservation(e.target.value as DiagnosticTask['observation'])}>
      {inventory ? inventory.tools.flatMap(tool => tool.observation ? [
        <option key={tool.id} value={tool.observation} disabled={tool.state !== 'available'}>{tool.label}</option>,
      ] : []) : <>
        <option value="readiness">Pod 就绪状态</option>
        <option value="events">关联 Kubernetes 事件</option>
        <option value="logs">最近容器日志</option>
        <option value="rollout">发布与版本历史</option>
        <option value="endpoints">服务端点</option>
        <option value="metrics">工作负载指标</option>
      </>}
    </select></label>
    {error && <span role="alert">{error}</span>}
    <button type="submit" className="toolbar-button primary" disabled={busy || !target || !objective.trim()}>{busy ? '创建中…' : '创建子任务'}</button>
  </form>;
}

export function ThreadList({ view, onViewChange, threads, selectedId, selectedAgentId, onSelect, onSelectAgent, workerNames }: ThreadListProps) {
  const { availability, api } = useConsole();
  const [viewOverride, setViewOverride] = useState<'graph' | 'tree' | null>(null);
  const activeView = onViewChange ? view : (viewOverride ?? view);
  function switchView(next: 'graph' | 'tree') {
    if (onViewChange) onViewChange(next);
    else setViewOverride(next);
  }
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [formParent, setFormParent] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState('');
  const [focusedId, setFocusedId] = useState('router');
  const [clock, setClock] = useState(Date.now);
  const treeRef = useRef<HTMLDivElement>(null);
  const selected = threads.find(t => t.id === selectedId);
  const parent = threads.find(t => t.id === formParent);
  const needle = query.trim().toLowerCase();
  const hasRunningAgent = activeView === 'tree' && threads.some(thread => thread.agentTeam?.some(agent => agent.status === 'running'));
  useEffect(() => {
    if (!hasRunningAgent) return;
    const interval = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [hasRunningAgent]);
  const { children, visible } = useMemo(() => {
    const lookup = new Map(threads.map(t => [t.id, t]));
    const children = new Map<string, Thread[]>();
    const visible = new Set<string>();
    for (const thread of threads) {
      const parentId = thread.parentThreadId && lookup.has(thread.parentThreadId) ? thread.parentThreadId : 'router';
      const siblings = children.get(parentId) ?? [];
      siblings.push(thread);
      children.set(parentId, siblings);
      if (!needle) {
        visible.add(thread.id);
        continue;
      }
      const agentText = (thread.agentTeam ?? []).flatMap(agent =>
        [agentDisplayName(agent.role), agentStates[agent.status] ?? '已记录', agent.summary ?? '']);
      const display = getThreadStatusPresentation(threadDisplayStatus(thread, availability));
      const text = [taskLabel(thread), incidentResource(thread), thread.objective, assignedWorkerName(thread, workerNames), display.label, ...agentText]
        .join(' ').toLocaleLowerCase();
      if (text.includes(needle)) {
        let item: Thread | undefined = thread;
        while (item && !visible.has(item.id)) {
          visible.add(item.id);
          item = item.parentThreadId ? lookup.get(item.parentThreadId) : undefined;
        }
      }
    }
    for (const list of children.values()) {
      list.sort((a, b) => Number(a.status === 'resolved') - Number(b.status === 'resolved'));
    }
    return { children, visible };
  }, [threads, needle, workerNames, availability]);

  const rootOpen = Boolean(needle) || !collapsed.has('router');
  const direct = useMemo(() => children.get('router') ?? [], [children]);
  const runningCount = direct.filter(thread => thread.status === 'running').length;
  const pendingCount = direct.filter(thread => thread.status === 'pending_approval').length;
  const graphNodes = useMemo(() => {
    if (activeView !== 'graph') return [];
    const result: WorktreeGraphNode[] = [{
      id: 'router',
      kind: 'router',
      title: 'Router',
      meta: `${threads.length} 项诊断事务`,
      status: 'healthy',
      statusLabel: [runningCount ? `${runningCount} 项执行中` : '', pendingCount ? `${pendingCount} 项待审批` : '']
        .filter(Boolean).join(' · ') || '持续监看集群状态',
      hasChildren: threads.some(thread => visible.has(thread.id)),
      expanded: rootOpen,
    }];
    if (!rootOpen) return result;

    const visited = new Set<string>();
    const appendThread = (thread: Thread, parentId: string) => {
      if (!visible.has(thread.id) || visited.has(thread.id)) return;
      visited.add(thread.id);
      const team = visibleTeamMembers(thread.agentTeam ?? [], needle);
      const nestedThreads = children.get(thread.id) ?? [];
      const title = taskLabel(thread);
      const display = threadDisplayStatus(thread, availability);
      result.push({
        id: thread.id,
        parentId,
        kind: 'thread',
        title,
        meta: [incidentResource(thread), assignedWorkerName(thread, workerNames)].filter(Boolean).join(' · '),
        status: display,
        statusLabel: getThreadStatusPresentation(display).label,
        threadId: thread.id,
        selected: selectedId === thread.id && !selectedAgentId,
        hasChildren: team.length > 0 || nestedThreads.some(child => visible.has(child.id)),
        expanded: Boolean(needle) || !collapsed.has(thread.id),
      });
      if (!needle && collapsed.has(thread.id)) return;
      const appendAgent = (agent: AgentTeamMember, parentAgentId: string) => {
        const agentId = `${thread.id}|${agent.id}`;
        const childAgents = team.filter(child => child.parentRole === agent.role);
        const title = agentDisplayName(agent.role);
        result.push({
          id: agentId,
          parentId: parentAgentId,
          kind: 'agent',
          title,
          meta: '',
          summary: agent.summary ? agentText(agent.summary, agent) : undefined,
          status: agent.status,
          statusLabel: agentStates[agent.status] ?? '已记录',
          threadId: thread.id,
          agentId: agent.id,
          selected: selectedId === thread.id && selectedAgentId === agent.id,
          hasChildren: childAgents.length > 0,
          expanded: Boolean(needle) || !collapsed.has(agentId),
        });
        if (needle || !collapsed.has(agentId)) {
          for (const child of childAgents) appendAgent(child, agentId);
        }
      };
      const roots = team.filter(agent => !agent.parentRole || !team.some(parent => parent.role === agent.parentRole));
      for (const agent of roots) appendAgent(agent, thread.id);
      for (const child of nestedThreads) appendThread(child, thread.id);
    };

    for (const thread of direct) appendThread(thread, 'router');
    return result;
  }, [availability, children, collapsed, direct, needle, pendingCount, rootOpen, runningCount, selectedAgentId, selectedId, threads, activeView, visible, workerNames]);

  function toggle(id: string, expanded?: boolean) {
    setCollapsed(previous => {
      const next = new Set(previous);
      if (expanded ?? next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function focusRow(row: HTMLElement | null) {
    if (!row) return;
    const id = row.dataset.treeKey;
    if (id) {
      setFocusedId(id);
      row.tabIndex = 0;
    }
    row.focus();
  }

  function handleTreeKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = event.target;
    if (!(current instanceof HTMLElement) || !current.matches('[data-tree-key]')) return;
    const rows = [...(treeRef.current?.querySelectorAll<HTMLElement>('[data-tree-key]') ?? [])];
    const index = rows.indexOf(current);
    if (index < 0) return;
    const childGroup = current.querySelector<HTMLElement>(':scope > [role="group"]');
    const isExpanded = current.getAttribute('aria-expanded') === 'true';
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusRow(rows[Math.min(index + 1, rows.length - 1)]);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusRow(rows[Math.max(index - 1, 0)]);
        break;
      case 'Home':
        event.preventDefault();
        focusRow(rows[0]);
        break;
      case 'End':
        event.preventDefault();
        focusRow(rows.at(-1) ?? null);
        break;
      case 'ArrowRight':
        event.preventDefault();
        if (current.getAttribute('aria-expanded') === 'false') {
          const id = current.dataset.treeKey;
          if (id) toggle(id, true);
        } else if (isExpanded) {
          focusRow(childGroup?.querySelector<HTMLElement>('[data-tree-key]') ?? null);
        }
        break;
      case 'ArrowLeft':
        event.preventDefault();
        if (isExpanded) {
          const id = current.dataset.treeKey;
          if (id) toggle(id, false);
        } else {
          focusRow(current.parentElement?.closest('[role="treeitem"]') ?? null);
        }
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (current.dataset.treeKey === 'router') toggle('router');
        else if (current.dataset.agentId && current.dataset.threadId) {
          onSelectAgent?.(current.dataset.threadId, current.dataset.agentId);
        }
        else onSelect(current.dataset.treeKey ?? '');
        break;
      default:
        break;
    }
  }

  function agentRows(t: Thread, members: AgentTeamMember[], parentRole: AgentTeamMember['role'] | undefined, level: number): ReactNode {
    const parents = parentRole
      ? members.filter(agent => agent.parentRole === parentRole)
      : members.filter(agent => !agent.parentRole || !members.some(parent => parent.role === agent.parentRole));
    return parents.map(agent => {
      const agentKey = `${t.id}|${agent.id}`;
      const childAgents = members.filter(child => child.parentRole === agent.role);
      const open = Boolean(needle) || !collapsed.has(agentKey);
      const usage = agent.totalTokens && agent.totalTokens > 0 ? tokenLabel(agent.totalTokens) : undefined;
      const duration = agent.startedAt ? (() => {
        const started = Date.parse(agent.startedAt);
        const ended = agent.finishedAt ? Date.parse(agent.finishedAt) : clock;
        return Number.isFinite(started) && Number.isFinite(ended) ? durationLabel(ended - started) : undefined;
      })() : undefined;
      const displayAgentName = agentDisplayName(agent.role);
      const displaySummary = agent.summary ? agentText(agent.summary, agent) : undefined;
      const label = `${displayAgentName} · ${agentStates[agent.status]}`;
      return <li key={agent.id} role="none" className="wt-branch wt-team-branch">
        <div role="treeitem" aria-level={level} aria-expanded={childAgents.length ? open : undefined}
          aria-selected={selectedAgentId === agent.id && selectedId === t.id} aria-label={label}
          data-tree-key={agentKey} data-agent-id={agent.id} data-thread-id={t.id}
          tabIndex={focusedId === agentKey ? 0 : -1} className="wt-treeitem"
          onFocus={() => setFocusedId(agentKey)} onClick={event => {
            if (event.target instanceof Element && event.target.closest('.wt-toggle')) return;
            if (event.target instanceof Element && event.target.closest('[role="treeitem"]') !== event.currentTarget) return;
            setFocusedId(agentKey);
            onSelectAgent?.(t.id, agent.id);
          }}>
          <div className={'wt-row' + (selectedAgentId === agent.id && selectedId === t.id ? ' is-selected' : '')}>
            <span className={'wt-status ' + (agent.status === 'completed' ? 'resolved' : agent.status)} aria-hidden="true">
              {agent.status === 'running' ? <LoaderCircle size={12} /> : agent.status === 'completed'
                ? <CircleCheck size={12} /> : agent.status === 'failed'
                  ? <CircleDot size={12} /> : <span className="wt-status-dot" />}
            </span>
            {childAgents.length > 0 ? <button type="button" tabIndex={-1} className="wt-toggle wt-icon"
              aria-label={`${open ? '收起' : '展开'} ${displayAgentName}`} aria-expanded={open} disabled={Boolean(needle)}
              onClick={() => toggle(agentKey)}>{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>
              : <span className="wt-leaf" aria-hidden="true"><Bot size={11} /></span>}
            <div className="wt-select thread-row" title={[displayAgentName, agentStates[agent.status], usage, duration, displaySummary].filter(Boolean).join(' · ')}>
              <span className="wt-title">{displayAgentName}</span>
              {usage && <span className="wt-usage">{usage}</span>}
              <span className={'wt-status-label ' + agent.status}>{agentStates[agent.status]}</span>
              {duration && <span className="wt-time">{duration}</span>}
            </div>
          </div>
          {childAgents.length > 0 && open && <ul role="group" className="wt-children wt-descendants">
            {agentRows(t, members, agent.role, level + 1)}
          </ul>}
        </div>
      </li>;
    });
  }

  function rows(parentId: string, level = 2): ReactNode {
    return (children.get(parentId) ?? []).filter(t => visible.has(t.id)).map(t => {
      const team = visibleTeamMembers(t.agentTeam ?? [], needle);
      const visibleChildThreads = (children.get(t.id) ?? []).some(child => visible.has(child.id));
      const hasChildren = visibleChildThreads || team.length > 0;
      const open = Boolean(needle) || !collapsed.has(t.id);
      const title = taskLabel(t);
      const worker = assignedWorkerName(t, workerNames);
      const display = threadDisplayStatus(t, availability);
      const displayLabel = getThreadStatusPresentation(display).label;
      const metadata = [incidentResource(t), worker, displayLabel,
        display === 'retrying' && t.retryAt ? `计划重试 ${displayTimestamp(t.retryAt)}` : '',
        t.totalTokens ? tokenLabel(t.totalTokens) : '', durationLabel(t.durationMs)].filter(Boolean).join(' · ');
      const label = `${title} · ${worker} · ${displayLabel}`;
      return <li key={t.id} role="none" className="wt-branch">
        <div role="treeitem" aria-level={level} aria-expanded={hasChildren ? open : undefined}
          aria-selected={selectedId === t.id} aria-label={label} data-tree-key={t.id} data-tree-agent
          tabIndex={focusedId === t.id ? 0 : -1} className="wt-treeitem"
          onFocus={() => setFocusedId(t.id)} onClick={event => {
            if (event.target instanceof Element && event.target.closest('.wt-toggle')) return;
            if (event.target instanceof Element && event.target.closest('[role="treeitem"]') !== event.currentTarget) return;
            setFocusedId(t.id);
            onSelect(t.id);
          }}>
          <div className={'wt-row' + (selectedId === t.id ? ' is-selected' : '')}>
            <span className={'wt-status ' + display} aria-hidden="true">
              {threadNeedsAttention(display) ? <CircleAlert size={13} /> : t.status === 'running' ? <LoaderCircle size={13} /> : t.status === 'resolved'
                ? <CircleCheck size={13} /> : t.status === 'pending_approval'
                  ? <CircleDot size={13} /> : <span className="wt-status-dot" />}
            </span>
            {hasChildren && <button type="button" tabIndex={-1} className="wt-toggle wt-icon"
              aria-label={`${open ? '收起' : '展开'} ${title}`} aria-expanded={open} disabled={Boolean(needle)}
              onClick={() => toggle(t.id)}>
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>}
            {!visibleChildThreads && team.length === 0 && <span className="wt-leaf" aria-hidden="true"><Bot size={12} /></span>}
            <div className="wt-select thread-row" title={`${title} · ${metadata}`}>
              <span className="wt-title">{title}</span>
              <span className="wt-agent-name">{worker}</span>
              {t.totalTokens > 0 && <span className="wt-usage">{tokenLabel(t.totalTokens)}</span>}
              <span className={'wt-status-label ' + display}>{displayLabel}</span>
              {t.status === 'queued' && api.cancelThread && (
                <button type="button" tabIndex={-1} className="wt-cancel-queued" disabled={cancellingId === t.id}
                  onClick={event => {
                    event.stopPropagation();
                    setCancelError('');
                    setCancellingId(t.id);
                    void Promise.resolve(api.cancelThread?.(t.id))
                      .catch(cause => {
                        const msg = cause instanceof Error
                          ? userFacingText(cause.message, '取消排队任务失败，任务可能已开始执行。')
                          : '取消排队任务失败，请稍后重试。';
                        setCancelError(msg);
                      })
                      .finally(() => setCancellingId(current => (current === t.id ? null : current)));
                  }}>
                  {cancellingId === t.id ? '取消中' : '取消'}
                </button>
              )}
              <span className="wt-time" title={durationLabel(t.durationMs)}>{durationLabel(t.durationMs)}</span>
            </div>
          </div>
          {hasChildren && open && <ul role="group" className="wt-children wt-descendants">
            {agentRows(t, team, undefined, level + 1)}
            {rows(t.id, level + 1)}
          </ul>}
        </div>
      </li>;
    });
  }
  function selectCreated(threadId: string) {
    setQuery('');
    setCollapsed(new Set());
    onSelect(threadId);
  }
  const viewToggle = (
    <button
      type="button"
      className="wt-view-switch"
      aria-label={activeView === 'graph' ? '切换至 Worktree 列表' : '切换至子智能体树状图'}
      title={activeView === 'graph' ? '切换至 Worktree 列表' : '切换至子智能体树状图'}
      onClick={() => switchView(activeView === 'graph' ? 'tree' : 'graph')}
    >
      {activeView === 'graph'
        ? <><ListTree size={13} /><span>列表</span></>
        : <><Network size={13} /><span>树状图</span></>}
    </button>
  );

  if (activeView === 'graph') return <>
    <div className="pane-heading">
      <span className="pane-title"><GitFork size={14} /> 子智能体树</span>
      <div className="wt-heading-actions">{viewToggle}</div>
    </div>
    <WorktreeGraph nodes={graphNodes} emptyMessage={threads.length ? '' : '暂无诊断事务'}
      onSelect={onSelect} onSelectAgent={(threadId, agentId) => onSelectAgent?.(threadId, agentId)} onToggle={toggle} />
  </>;

  return <>
    <div className="pane-heading">
      <span className="pane-title"><GitFork size={14} /> Worktree</span>
      <div className="wt-heading-actions">
        <button type="button" className="wt-icon" disabled={!selected} aria-label="创建只读子任务" title="创建只读子任务" onClick={() => setFormParent(selectedId)}><Plus size={15} /></button>
        {viewToggle}
      </div>
    </div>
    <label className="search-field"><Search size={13} /><input type="search" aria-label="搜索诊断任务" value={query} placeholder="搜索任务或工作负载" onChange={e => setQuery(e.target.value)} /></label>
    <div className="pane-content wt-content">
      {cancelError && <div className="action-error" role="alert">{cancelError}</div>}
      {parent && <CreateChild key={parent.id} parent={parent} close={() => setFormParent(null)} select={selectCreated} />}
      <div className="wt-tree" ref={treeRef} role="tree" aria-label="Router 子智能体团队" onKeyDown={handleTreeKeyDown}>
        <ul className="wt-tree-list">
          <li role="none" className="wt-router-node">
            <div role="treeitem" aria-level={1} aria-expanded={rootOpen} aria-selected="false"
              aria-label="Router 分配的工作任务" data-tree-key="router" tabIndex={focusedId === 'router' ? 0 : -1}
              className="wt-treeitem" onFocus={() => setFocusedId('router')}
              onClick={event => {
                if (event.target instanceof Element && event.target.closest('[role="treeitem"]') !== event.currentTarget) return;
                setFocusedId('router');
                toggle('router');
              }}>
              <div className="wt-row wt-router-row">
              <span className="wt-status healthy" aria-hidden="true"><Network size={13} /></span>
              <div className="wt-root wt-select">
                <span className="wt-router-label">Router</span>
                <span className="wt-router-count">{threads.length} 项事务</span>
                {runningCount > 0 && <span className="wt-count-active">{runningCount} 执行中</span>}
                {pendingCount > 0 && <span className="wt-count-pending">{pendingCount} 待审批</span>}
                {rootOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </div>
            </div>
              {rootOpen && <ul role="group" className="wt-tree-list wt-children">{rows('router')}</ul>}
            </div>
          </li>
        </ul>
      </div>
      {visible.size === 0 && <div className="empty-state">{threads.length ? '没有匹配的诊断任务' : '暂无诊断任务'}</div>}
    </div>
  </>;
}
