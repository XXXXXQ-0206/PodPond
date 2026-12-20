import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Activity, ArrowUpRight, Boxes, Database, FileCode2, GitBranch, Play, Plug, RefreshCw, Search, ShieldCheck, Terminal, Wrench, X } from 'lucide-react';
import { Button } from '../components/shared/Button';
import { StatusBadge } from '../components/shared/StatusBadge';
import { useModalFocus } from '../components/shared/useModalFocus';
import { ToolEvidence } from '../components/tools/ToolEvidence';
import { toolCatalog, type ToolDefinition, type ToolRisk } from '../components/tools/toolCatalog';
import { useConsole } from '../state/ConsoleContext';
import type { Thread, TraceStep } from '../types/domain';
import { DISPLAY_NAMESPACE, createWorkerNames, displayTimestamp, incidentResource, incidentTitle, workerName } from '../types/presentation';
import type { McpServerState, McpToolInfo, McpToolResult } from '../types/controlPlane';
import type { ToolCapability, ToolInventory, ToolRun } from '../types/tools';
import '../components/tools/tools.css';

const sources = {
  router: { label: 'Router', icon: GitBranch },
  kubernetes: { label: 'Kubernetes', icon: Boxes },
  prometheus: { label: 'Prometheus', icon: Activity },
  spill: { label: '日志存档', icon: Database },
  policy: { label: '变更策略', icon: ShieldCheck },
  workspace: { label: '工作区与文件', icon: FileCode2 },
  terminal: { label: '沙箱终端', icon: Terminal },
  mcp: { label: 'MCP 扩展', icon: Plug },
  history: { label: '历史记录', icon: Wrench },
} as const;
const risks = {
  read: { label: '只读', tone: 'healthy' },
  dispatch: { label: '调度', tone: 'info' },
  guarded: { label: '按策略校验', tone: 'warning' },
  high: { label: '人工审批', tone: 'warning' },
  unknown: { label: '策略未声明', tone: 'info' },
} as const;
const riskFilters = ['all', 'read', 'dispatch', 'guarded', 'high'] as const;
const stateLabels = { available: '可用', unavailable: '不可用', mock: '模拟', history: '仅历史' };
const mockSources = {
  Router: 'router', Kubernetes: 'kubernetes', Prometheus: 'prometheus', Spill: 'spill',
  策略引擎: 'policy', 运行时观测: 'history', 工作区: 'workspace', 沙箱终端: 'terminal',
} as const;

function sourceMeta(source: string) {
  return Object.prototype.hasOwnProperty.call(sources, source)
    ? sources[source as keyof typeof sources]
    : sources.history;
}

function riskMeta(risk: string) {
  return Object.prototype.hasOwnProperty.call(risks, risk)
    ? risks[risk as keyof typeof risks]
    : risks.unknown;
}

type Entry = Omit<ToolCapability, 'label' | 'state' | 'risk' | 'source'> & {
  state: keyof typeof stateLabels;
  risk: ToolRisk;
  source: keyof typeof sources;
  mock?: ToolDefinition;
};
type ToolUse = { incident: Thread; thread: Thread; step: TraceStep };
type Load = { api: object; inventory?: ToolInventory; error?: string };
type RunTool = (id: string, target: string) => Promise<ToolRun>;

function collectCalls(threads: Thread[]) {
  const byId = new Map(threads.map(thread => [thread.id, thread]));
  const calls = new Map<string, ToolUse[]>();
  for (const thread of threads) {
    let incident = thread;
    const seen = new Set<string>();
    while (incident.parentThreadId && !seen.has(incident.id)) {
      seen.add(incident.id);
      const parent = byId.get(incident.parentThreadId);
      if (!parent) break;
      incident = parent;
    }
    for (const step of thread.steps) {
      if (!step.toolCall) continue;
      const name = step.toolCall.name;
      const uses = calls.get(name) ?? [];
      uses.push({ incident, thread, step });
      calls.set(name, uses);
    }
  }
  return calls;
}

function usesOf(tool: Entry, calls: Map<string, ToolUse[]>) {
  return [...new Set([tool.id, ...(tool.traceNames ?? [])])].flatMap(name => calls.get(name) ?? [])
    .filter(({ step }) => {
      const args = step.toolCall?.args;
      if (!tool.observation || !args || typeof args !== 'object') return true;
      if ('observation' in args) return args.observation === tool.observation;
      return step.toolCall?.name !== 'observe_demo_app';
    })
    .sort((a, b) => b.step.timestamp.localeCompare(a.step.timestamp));
}

function mockEntry(tool: ToolDefinition): Entry {
  return {
    id: tool.name, description: tool.description,
    source: mockSources[tool.source], risk: tool.risk,
    state: 'mock', mock: tool,
  };
}

function toolActors(tool: Entry) {
  if (tool.mock) return tool.mock.actors;
  if (tool.observation) return '诊断 Worker、值班人员';
  if (tool.source === 'spill') return 'Worker、值班人员';
  if (tool.source === 'workspace') return 'Router、诊断 Worker、值班人员';
  if (tool.source === 'terminal') return '隔离 Worker、变更执行器';
  if (tool.source === 'mcp') return '诊断 Worker、模型分析、值班人员';
  if (tool.source === 'router') return 'Router';
  if (tool.source === 'history') return '执行轨迹';
  if (tool.source === 'policy' && tool.risk === 'read') return 'Router、诊断 Worker';
  return '变更执行器';
}

function toolScope(tool: Entry) {
  if (tool.source === 'mcp') return tool.mcpServerName ? `MCP · ${tool.mcpServerName}` : 'MCP 只读扩展';
  if (tool.source === 'workspace') return tool.mock?.scope ?? '受控工作区';
  if (tool.source === 'terminal') return tool.mock?.scope ?? 'Worktree 沙箱';
  if (tool.id === 'read_incident_memory') return tool.mock?.scope ?? '历史事件库';
  return tool.mock?.scope ?? (tool.source === 'spill' || tool.source === 'history' ? '当前事务' : DISPLAY_NAMESPACE);
}

function ToolState({ state }: { state: Entry['state'] }) {
  return <span className={`tool-state ${state}`}><i aria-hidden="true" />{stateLabels[state] ?? '未知'}</span>;
}

const liveSchemas: Record<string, Record<string, string>> = {
  read_file: { path: 'string (workspace-relative)', start_line: 'integer (optional)', end_line: 'integer (optional)' },
  write_file: { path: 'string (workspace-relative)', content: 'string', mode: 'overwrite | append' },
  edit_file: { path: 'string (workspace-relative)', target: 'string (exact match)', replacement: 'string' },
  list_directory: { path: 'string (workspace-relative)', depth: 'integer (1..4)' },
  search_files: { pattern: 'string (regex)', path: 'string (optional)', glob: 'string (optional)' },
  read_k8s_manifest: { namespace: DISPLAY_NAMESPACE, kind: 'Deployment | Service | ConfigMap', name: 'string' },
  preview_dry_run_diff: { namespace: DISPLAY_NAMESPACE, deployment: 'string', patch: 'JSON / YAML patch' },
  run_sandbox_command: { command: 'string (bounded)', cwd: 'string (worktree)', timeout_ms: 'integer (1000..15000)' },
  read_incident_memory: { fingerprint: 'string', top_k: 'integer (1..10)' },
  write_postmortem_note: { thread_id: 'string', markdown: 'string' },
  observe_demo_app: { namespace: `${DISPLAY_NAMESPACE} (fixed)`, deployment: 'string (optional)', observation: 'readiness | events | logs | rollout | endpoints | metrics' },
  list_pod_readiness: { namespace: DISPLAY_NAMESPACE, deployment: 'string' },
  list_k8s_events: { namespace: DISPLAY_NAMESPACE, deployment: 'string' },
  tail_pod_logs: { namespace: DISPLAY_NAMESPACE, pod: 'string', previous: 'boolean (optional)' },
  inspect_deployment_rollout: { namespace: DISPLAY_NAMESPACE, deployment: 'string' },
  inspect_service_endpoints: { namespace: DISPLAY_NAMESPACE, deployment: 'string' },
  query_workload_metrics: { namespace: DISPLAY_NAMESPACE, deployment: 'string' },
  delegate_sre_team: { delegations: 'array<{ agent_type: diagnostician | recovery_reviewer, prompt: string }>' },
  k8s_scale_deployment: { deployment: 'order-api | redis-store', replicas: 'integer (1..3)', proposalId: 'string' },
  k8s_patch_resources: { deployment: 'order-api', memoryMiB: 'integer (128..2048)', proposalId: 'string' },
  k8s_rollout_deployment: { deployment: 'order-api', targetImage: 'string (rollback)', proposalId: 'string' },
  recover_redis: { deployment: 'redis-store', replicas: '1', proposalId: 'string' },
};

function toolSchema(tool: Entry) {
  return tool.schema ?? tool.mock?.schema ?? liveSchemas[tool.id];
}

function ToolDetail({ tool, uses, names, targets, runTool, close, onOpenIncident }: {
  tool: Entry;
  uses: ToolUse[];
  names: ReturnType<typeof createWorkerNames>;
  targets: string[];
  runTool?: RunTool;
  close: () => void;
  onOpenIncident?: (id: string) => void;
}) {
  const dialog = useModalFocus(close);
  const [target, setTarget] = useState(targets[0] ?? '');
  const [run, setRun] = useState<ToolRun>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canRun = tool.observation && tool.risk === 'read' && tool.state === 'available' && runTool;

  async function execute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canRun || !targets.includes(target) || busy) return;
    setBusy(true);
    setRun(undefined);
    setError('');
    try {
      setRun(await canRun(tool.id, target));
    } catch {
      setError('本次检查失败。请确认控制面连接与工作负载状态后重试。');
    } finally {
      setBusy(false);
    }
  }

  return <div className="drawer-backdrop centered" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="tool-detail" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="tool-detail-title">
      <header className="tool-detail-header">
        <div><h2 id="tool-detail-title"><code>{tool.id}</code></h2><p>{tool.description}</p></div>
        <Button type="button" aria-label="关闭工具详情" title="关闭" icon={<X size={16} />} onClick={close} />
      </header>
      <div className="tool-detail-body">
        <dl className="tool-fields">
          <div><dt>来源</dt><dd>{sourceMeta(tool.source).label}</dd></div>
          <div><dt>风险</dt><dd><StatusBadge tone={riskMeta(tool.risk).tone}>{riskMeta(tool.risk).label}</StatusBadge></dd></div>
          <div><dt>可调用角色</dt><dd>{toolActors(tool)}</dd></div>
          <div><dt>作用范围</dt><dd><code>{toolScope(tool)}</code></dd></div>
          <div><dt>状态</dt><dd><ToolState state={tool.state} /></dd></div>
        </dl>
        {tool.reason && <p className="tool-note">{tool.reason}</p>}
        {tool.risk === 'high' && tool.state !== 'mock' && <p className="tool-note">在故障档案中预览变更，经 Router 审批后执行。</p>}
        {tool.observation && tool.state === 'available' && !runTool && <p className="tool-note">控制面连接恢复后可运行检查。</p>}
        {canRun && <form className="tool-runner" onSubmit={execute}>
          <label>工作负载<select value={target} disabled={busy || !targets.length}
            onChange={event => { setTarget(event.target.value); setRun(undefined); setError(''); }}>
            {!targets.length && <option value="">暂无可选工作负载</option>}
            {targets.map(name => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <Button type="submit" variant="primary" icon={<Play size={13} />} disabled={!targets.includes(target)}
            aria-disabled={busy || undefined}>
            {busy ? '检查中…' : '运行只读检查'}
          </Button>
        </form>}
        {error && <p className="tool-error" role="alert">{error}</p>}
        {run && <ToolEvidence run={run} observation={tool.observation} />}
        {toolSchema(tool) && <details className="tool-json"><summary>参数 Schema</summary>
          <dl className="tool-facts">{Object.entries(toolSchema(tool)!).map(([name, type]) =>
            <div key={name}><dt><code>{name}</code></dt><dd>{type}</dd></div>)}</dl>
        </details>}
        <h3>近期调用 <span>{uses.length}</span></h3>
        {uses.length ? <ol className="tool-calls">
          {uses.slice(0, 8).map(({ incident, thread, step }) => <li key={thread.id + '/' + step.id}>
            <div><strong>{incidentTitle(incident)}</strong>
              <span>{incidentResource(thread)} · {step.roleType === 'worker' ? workerName(step.role, names) : step.role} · {displayTimestamp(step.timestamp)}</span></div>
            {onOpenIncident && <Button type="button" aria-label={`查看故障 ${incidentTitle(incident)}`}
              onClick={() => { close(); onOpenIncident(incident.id); }} icon={<ArrowUpRight size={14} />}>故障档案</Button>}
          </li>)}
        </ol> : <p className="tool-note">当前故障记录暂无此工具的调用。</p>}
      </div>
    </section>
  </div>;
}

export function ToolsPage({ selectedTool, onOpenIncident }: {
  selectedTool?: string;
  onOpenIncident?: (id: string) => void;
}) {
  const { api, state, isMock, connection } = useConsole();
  const [query, setQuery] = useState('');
  const [risk, setRisk] = useState<(typeof riskFilters)[number]>('all');
  const [detailName, setDetailName] = useState(selectedTool);
  const [load, setLoad] = useState<Load>();
  const [refresh, setRefresh] = useState(0);
  const mcpBridge = (window.podpondDesktop ?? window.superAiopsDesktop)?.mcp;
  const [mcpServers, setMcpServers] = useState<McpServerState[]>([]);
  const [mcpArgsText, setMcpArgsText] = useState<Record<string, string>>({});
  const [mcpResults, setMcpResults] = useState<Record<string, McpToolResult>>({});
  const [mcpErrors, setMcpErrors] = useState<Record<string, string>>({});
  const [mcpBusy, setMcpBusy] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!mcpBridge) return;
    let active = true;
    void mcpBridge.listServers().then(list => { if (active) setMcpServers(list); }).catch(() => undefined);
    return () => { active = false; };
  }, [mcpBridge]);
  async function invokeMcp(tool: McpToolInfo) {
    const key = tool.serverId + ':' + tool.name;
    if (mcpBusy[key]) return;
    setMcpBusy(prev => ({ ...prev, [key]: true }));
    setMcpErrors(prev => ({ ...prev, [key]: '' }));
    try {
      const raw = (mcpArgsText[key] ?? '').trim();
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON 参数必须为对象，例如 {"query":"up"}');
      }
      const argsObj = parsed as Record<string, unknown>;
      const res = mcpBridge
        ? await mcpBridge.callTool(tool.serverId, tool.name, argsObj)
        : api.callRelayMcp
          ? await api.callRelayMcp({ serverId: tool.serverId, toolName: tool.name, arguments: argsObj })
          : (() => { throw new Error('当前未连接到可用的 MCP 通道'); })();
      setMcpResults(prev => ({ ...prev, [key]: res }));
    } catch (cause) {
      setMcpErrors(prev => ({ ...prev, [key]: cause instanceof Error ? cause.message : 'MCP 调用失败' }));
    } finally {
      setMcpBusy(prev => ({ ...prev, [key]: false }));
    }
  }
  useEffect(() => { setDetailName(selectedTool); }, [selectedTool]);
  useEffect(() => {
    if (isMock || !api.listTools) return;
    let active = true;
    api.listTools().then(inventory => {
      if (active) setLoad({ api, inventory });
    }).catch(() => {
      if (active) setLoad(previous => ({
        api, inventory: previous?.api === api ? previous.inventory : undefined,
        error: '无法读取控制面的工具目录。',
      }));
    });
    return () => { active = false; };
  }, [api, isMock, connection, refresh]);

  const inventory = load?.api === api ? load.inventory : undefined;
  const error = load?.api === api ? load.error : undefined;
  const loading = !isMock && !error && !inventory && Boolean(api.listTools);
  const threads = state.snapshot.threads;
  const names = useMemo(() => createWorkerNames(threads), [threads]);
  const calls = useMemo(() => collectCalls(threads), [threads]);
  const entries = useMemo(() => {
    const catalog: Entry[] = isMock ? toolCatalog.map(mockEntry) : (inventory?.tools ?? []).map(tool => ({
      ...tool, risk: tool.risk === 'approval' ? 'high' : tool.risk,
    }));
    const registryNames = new Set(catalog.flatMap(tool => [tool.id, ...(tool.traceNames ?? [])]));
    for (const name of calls.keys()) {
      if (!registryNames.has(name)) catalog.push({
        id: name, source: 'history', state: 'history',
        risk: 'unknown', description: '来自已保留的故障执行轨迹。',
      });
    }
    return catalog;
  }, [calls, inventory, isMock]);
  const term = query.trim().toLocaleLowerCase();
  const shown = useMemo(() => entries.filter(tool => (risk === 'all' || risk === tool.risk) &&
    (!term || [tool.id, tool.description, sourceMeta(tool.source).label, toolActors(tool), toolScope(tool)]
      .some(value => value.toLocaleLowerCase().includes(term)))), [entries, risk, term]);
  const detail = entries.find(tool => tool.id === detailName) ?? entries.find(tool =>
    detailName && tool.traceNames?.includes(detailName));
  const runTool = api.runTool?.bind(api);

  const remoteMcpTools = inventory?.mcpTools ?? [];
  const hasRemoteMcpSection = !mcpServers.some(s => s.tools.length > 0) && remoteMcpTools.length > 0 && Boolean(api.callRelayMcp);

  return <div className="tools-page">
    <div className="tools-content">
      <header className="tools-header">
        <h1>工具</h1>
        <span className="tool-source">{isMock ? '模拟工具目录' : '控制面工具目录'}</span>
      </header>
      <div className="tools-controls">
        <label className="search-field"><Search size={15} /><input type="search" value={query}
          onChange={event => setQuery(event.target.value)} aria-label="搜索工具" placeholder="搜索工具、来源或 Agent" /></label>
        <div className="tool-filters" role="group" aria-label="工具风险">
          {riskFilters.map(filter => <button key={filter} type="button" className="tab-button"
            aria-pressed={risk === filter} onClick={() => setRisk(filter)}>{filter === 'all' ? '全部' : risks[filter].label}</button>)}
        </div>
      </div>
      {error && <div className="tool-load-error">
        <p className="tool-error" role="alert">{error}{inventory && ' 正在显示上次成功读取的目录。'}</p>
        <Button type="button" variant="secondary" icon={<RefreshCw size={14} />}
          onClick={() => setRefresh(value => value + 1)}>重试</Button>
      </div>}
      {loading && <p className="tool-note" role="status">正在读取工具目录…</p>}
      {!isMock && !api.listTools && <p className="tool-note">当前连接没有提供工具目录。</p>}
      <h2 className="tool-list-heading">工具目录 <span>{shown.length}</span></h2>
      {shown.length > 0 ? <div className="tool-grid">
        {shown.map(tool => {
          const { icon: Icon, label } = sourceMeta(tool.source);
          const callCount = usesOf(tool, calls).length;
          const { tone, label: riskLabel } = riskMeta(tool.risk);
          return <article key={tool.id} className="tool-card">
            <header>
              <span className="tool-icon"><Icon size={18} aria-hidden="true" /></span>
              <div><h3><code>{tool.id}</code></h3><span className="tool-source">{label} · {toolActors(tool)}</span></div>
            </header>
            <p>{tool.description}</p>
            <footer>
              <StatusBadge tone={tone}>{riskLabel}</StatusBadge>
              {tool.state === 'unavailable' ? <ToolState state={tool.state} /> :
                <span className="tool-source">{callCount ? `${callCount} 次调用` : toolScope(tool)}</span>}
              <Button type="button" variant="secondary" aria-label={`查看 ${tool.id} 详情`}
                onClick={() => setDetailName(tool.id)}>查看详情</Button>
            </footer>
          </article>;
        })}
      </div> : !loading && !error && <div className="empty-state">没有匹配的工具</div>}
      {(mcpServers.some(s => s.tools.length > 0) || hasRemoteMcpSection) && <section className="mcp-tools-section" aria-label="外部 MCP 工具" style={{ marginTop: 28 }}>
        <h2 className="tool-list-heading">外部 MCP 工具（只读）<span>{mcpServers.some(s => s.tools.length > 0) ? mcpServers.reduce((n, s) => n + s.tools.length, 0) : remoteMcpTools.length}</span></h2>
        <div className="tool-grid">
          {(mcpServers.some(s => s.tools.length > 0)
            ? mcpServers.flatMap(server => server.tools)
            : remoteMcpTools
          ).map(tool => {
            const key = tool.serverId + ':' + tool.name;
            const res = mcpResults[key];
            const err = mcpErrors[key];
            return <article key={key} className="tool-card">
              <header>
                <div><h3><code>{tool.name}</code></h3><span className="tool-source">MCP · {tool.serverName}</span></div>
              </header>
              <p>{tool.description || '外部只读 MCP 工具'}</p>
              <input type="text" aria-label={`${tool.name} JSON 参数`} placeholder='JSON 参数，如 {"query":"up"}'
                value={mcpArgsText[key] ?? ''} onChange={e => setMcpArgsText(prev => ({ ...prev, [key]: e.target.value }))} />
              {err && <p className="tool-error" role="alert">{err}</p>}
              {res && <pre className="tool-note" style={{ maxHeight: 160, overflow: 'auto', margin: 0 }}>{JSON.stringify(res.content, null, 2)}</pre>}
              <footer>
                <StatusBadge tone="info">MCP 只读</StatusBadge>
                <Button type="button" variant="secondary" disabled={Boolean(mcpBusy[key])} onClick={() => void invokeMcp(tool)}>
                  {mcpBusy[key] ? '调用中…' : '调用检查'}
                </Button>
              </footer>
            </article>;
          })}
        </div>
      </section>}
    </div>
    {detail && <ToolDetail key={detail.id} tool={detail} uses={usesOf(detail, calls)} names={names}
      targets={inventory?.targets ?? []} runTool={error || connection !== 'connected' ? undefined : runTool}
      close={() => setDetailName(undefined)} onOpenIncident={onOpenIncident} />}
  </div>;
}
