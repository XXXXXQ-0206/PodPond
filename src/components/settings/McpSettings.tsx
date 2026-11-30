import { Plus, RefreshCw, Server, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { McpBridge, McpServerState, McpTransport } from '../../types/controlPlane';
import { Button } from '../shared/Button';
import { StatusBadge } from '../shared/StatusBadge';

export function McpSettings({ bridge }: { bridge: McpBridge }) {
  const [servers, setServers] = useState<McpServerState[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<McpTransport>('stdio');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [url, setUrl] = useState('');

  const load = useCallback(async (refresh = false) => {
    setError('');
    try {
      const rows = refresh ? await bridge.refresh() : await bridge.listServers();
      setServers(rows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取 MCP 服务器列表失败');
    } finally {
      setLoading(false);
    }
  }, [bridge]);

  useEffect(() => { void load(false); }, [load]);

  async function handleAdd(event: FormEvent) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const next = await bridge.saveServer({
        name: name.trim(),
        transport,
        enabled: true,
        ...(transport === 'stdio'
          ? { command: command.trim(), args: argsText.trim() ? argsText.trim().split(/\s+/) : [] }
          : { url: url.trim() }),
      });
      setServers(next);
      setName('');
      setCommand('');
      setArgsText('');
      setUrl('');
      setAdding(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存 MCP 服务器失败');
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(server: McpServerState) {
    setBusy(true);
    setError('');
    try {
      const next = await bridge.saveServer({ ...server, enabled: !server.enabled });
      setServers(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '切换 MCP 状态失败');
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError('');
    try {
      const next = await bridge.removeServer(id);
      setServers(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '移除 MCP 服务器失败');
    } finally {
      setBusy(false);
    }
  }

  return <section className="settings-section" aria-label="MCP 工具提供方配置">
    <div className="settings-section-heading">
      <h2>MCP 工具提供方（只读扩展）</h2>
    </div>
    <div className="settings-card">
      <div className="settings-row settings-group-row">
        <div className="settings-description">
          <h3>已配置服务器（{servers.length}）</h3>
          <p>支持 stdio 本地子进程与 HTTPS/本机回环 HTTP MCP 服务。扩展工具受只读安全策略约束。</p>
        </div>
        <div className="settings-value" style={{ display: 'flex', gap: 8 }}>
          <Button icon={<RefreshCw size={13} />} disabled={busy || loading} onClick={() => void load(true)}>刷新探测</Button>
          <Button variant="primary" icon={<Plus size={13} />} disabled={busy} onClick={() => setAdding(v => !v)}>
            {adding ? '取消' : '接入 MCP'}
          </Button>
        </div>
      </div>

      {error && <p className="action-error" role="alert" style={{ padding: '0 16px 8px' }}>{error}</p>}

      {adding && <form className="settings-row" style={{ display: 'grid', gap: 10 }} onSubmit={e => void handleAdd(e)}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 8 }}>
          <label>名称
            <input type="text" required maxLength={64} placeholder="例如 prometheus-mcp" value={name} onChange={e => setName(e.target.value)} />
          </label>
          <label>协议
            <select value={transport} onChange={e => setTransport(e.target.value as McpTransport)}>
              <option value="stdio">stdio 命令</option>
              <option value="http">HTTP / Streamable</option>
            </select>
          </label>
        </div>
        {transport === 'stdio' ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label>可执行命令
              <input type="text" required placeholder="例如 npx 或 python" value={command} onChange={e => setCommand(e.target.value)} />
            </label>
            <label>启动参数（空格分隔）
              <input type="text" placeholder="例如 -m mcp_server_k8s" value={argsText} onChange={e => setArgsText(e.target.value)} />
            </label>
          </div>
        ) : (
          <label>服务地址 URL
            <input type="url" required placeholder="http://127.0.0.1:9100/mcp" value={url} onChange={e => setUrl(e.target.value)} />
          </label>
        )}
        <div><Button type="submit" variant="primary" disabled={busy || !name.trim()}>保存并测试连接</Button></div>
      </form>}

      {!loading && servers.length === 0 && <div className="settings-row">
        <span className="muted">尚未接入外部 MCP 服务器。添加后可在“工具目录”查看并调用只读工具。</span>
      </div>}

      {servers.map(server => (
        <div className="settings-row settings-group-row" key={server.id}>
          <div className="settings-description">
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Server size={13} /> {server.name}
              <StatusBadge tone={server.status === 'connected' ? 'healthy' : server.status === 'disabled' ? 'info' : 'error'}>
                {server.status === 'connected' ? `已连接 (${server.tools.length} 个工具)` : server.status === 'disabled' ? '已禁用' : '连接异常'}
              </StatusBadge>
            </h3>
            <p className="mono">{server.transport === 'stdio' ? `${server.command} ${(server.args ?? []).join(' ')}` : server.url}</p>
            {server.error && <p className="action-error">{server.error}</p>}
          </div>
          <div className="settings-value" style={{ display: 'flex', gap: 8 }}>
            <Button disabled={busy} onClick={() => void toggleEnabled(server)}>{server.enabled ? '禁用' : '启用'}</Button>
            <Button aria-label={`删除 ${server.name}`} disabled={busy} icon={<Trash2 size={13} />} onClick={() => void remove(server.id)} />
          </div>
        </div>
      ))}
    </div>
  </section>;
}
