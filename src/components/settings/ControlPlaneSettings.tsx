import { useEffect, useState, type FormEvent } from 'react';
import { Link2Off, LogIn, LogOut, RefreshCw, Save } from 'lucide-react';
import { useConsole } from '../../state/ConsoleContext';
import type { ControlPlaneBridge, ControlPlaneConfig, ControlPlaneStatus, ModelRelayStatus } from '../../types/controlPlane';
import { Button } from '../shared/Button';
import { StatusBadge } from '../shared/StatusBadge';

const emptyConfig: ControlPlaneConfig = { apiUrl: '', issuer: '', clientId: '' };
const relayLabels: Record<ModelRelayStatus['state'], string> = {
  disabled: '已关闭',
  waiting: '等待登录',
  ready: '待命',
  working: '处理中',
  unavailable: '暂不可用',
};

export function ControlPlaneSettings({ bridge }: { bridge: ControlPlaneBridge }) {
  const { controlPlane, setControlPlane, connection } = useConsole();
  const [draft, setDraft] = useState(controlPlane?.config ?? emptyConfig);
  const [devToken, setDevToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [relay, setRelay] = useState<ModelRelayStatus>({ enabled: false, state: 'disabled' });
  const [relayBusy, setRelayBusy] = useState(false);
  const connected = connection === 'connected' && Boolean(controlPlane?.session);

  useEffect(() => {
    if (relayBusy) return;
    let active = true;
    const update = () => void bridge.getRelayStatus().then(status => {
      if (active) setRelay(status);
    }).catch(() => undefined);
    update();
    const timer = setInterval(update, 2000);
    return () => { active = false; clearInterval(timer); };
  }, [bridge, controlPlane, relayBusy]);

  async function apply(action: () => Promise<ControlPlaneStatus>) {
    setBusy(true);
    setError('');
    try {
      const next = await action();
      setControlPlane(next);
      setDraft(next.config ?? emptyConfig);
      setDevToken('');
    } catch (cause) {
      setError(cause instanceof Error
        ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        : '控制面请求失败。');
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void apply(() => bridge.configure(draft));
  }

  async function toggleRelay() {
    setError('');
    setRelayBusy(true);
    try {
      setRelay(await bridge.setRelayEnabled(!relay.enabled));
    } catch (cause) {
      setError(cause instanceof Error
        ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        : '模型中继设置失败。');
    } finally {
      setRelayBusy(false);
    }
  }

  return <section className="settings-section" aria-labelledby="control-plane-heading">
    <div className="settings-section-heading"><h2 id="control-plane-heading">控制面连接</h2></div>
    <div className="settings-card">
      <div className="settings-row">
        <div className="settings-description">
          <h3 title={controlPlane?.session?.subject}>{controlPlane?.session?.displayName ?? (controlPlane?.session ? '值班操作员' : '操作员会话')}</h3>
          {controlPlane?.config && <p className="mono">{controlPlane.config.apiUrl}</p>}
        </div>
        <StatusBadge tone={connected ? 'healthy' : 'info'}>{connected ? '已连接' : controlPlane?.session ? '等待连接' : '未登录'}</StatusBadge>
      </div>
      <form className="settings-editor" onSubmit={save}>
        <fieldset disabled={busy}>
          <label className="settings-wide">控制面地址
            <input type="url" required value={draft.apiUrl} placeholder="https://podpond.example.internal"
              onChange={event => setDraft({ ...draft, apiUrl: event.target.value })} />
          </label>
          <label>OIDC 发行者
            <input type="url" value={draft.issuer} onChange={event => setDraft({ ...draft, issuer: event.target.value })} />
          </label>
          <label>OIDC 客户端 ID
            <input value={draft.clientId} onChange={event => setDraft({ ...draft, clientId: event.target.value })} />
          </label>
        </fieldset>
        <div className="settings-actions">
          <Button type="submit" variant="primary" icon={<Save size={13} />} disabled={busy}>保存连接</Button>
          {controlPlane?.config && <Button type="button" icon={<Link2Off size={13} />} disabled={busy}
            onClick={() => void apply(() => bridge.configure(null))}>断开并切回模拟</Button>}
        </div>
      </form>
      {controlPlane?.config && <form className="settings-editor" onSubmit={event => {
        event.preventDefault();
        void apply(() => controlPlane.loopbackDevelopment ? bridge.loginLocal(devToken) : bridge.login());
      }}>
        {controlPlane.loopbackDevelopment && !controlPlane.session && <fieldset disabled={busy}>
          <label className="settings-wide">本机开发令牌
            <input type="password" autoComplete="off" required value={devToken} onChange={event => setDevToken(event.target.value)} />
          </label>
        </fieldset>}
        <div className="settings-actions">
          {controlPlane.session
            ? <Button type="button" icon={<LogOut size={13} />} disabled={busy} onClick={() => void apply(() => bridge.logout())}>退出登录</Button>
            : <Button type="submit" variant="primary" icon={<LogIn size={13} />} disabled={busy}>
              {controlPlane.loopbackDevelopment ? '本机登录' : '使用系统浏览器登录'}
            </Button>}
          {!connected && <Button type="button" icon={<RefreshCw size={13} />} disabled={busy}
            onClick={() => void apply(() => bridge.getStatus())}>验证会话</Button>}
        </div>
      </form>}
      {controlPlane?.config && <div className="settings-row settings-group-row">
        <div className="settings-description">
          <h3>本机模型中继</h3>
          <p>启用后，托盘客户端使用当前模型配置转发获准的只读诊断请求。模型密钥保存在本机。</p>
          {relay.enabled && relay.state === 'unavailable' && (
            <p className="settings-feedback error">当前暂不可用，请确认「模型与 API」已启用有效配置且控制面会话正常。</p>
          )}
        </div>
        <div className="settings-value settings-relay-value">
          <StatusBadge tone={relay.state === 'ready' || relay.state === 'working' ? 'healthy' : 'info'}>
            {relayLabels[relay.state]}
          </StatusBadge>
          <button type="button" role="switch" className="settings-switch" aria-label="本机模型中继"
            aria-checked={relay.enabled} disabled={busy || relayBusy || (!controlPlane.session && !relay.enabled)}
            onClick={() => void toggleRelay()}><span /></button>
        </div>
      </div>}
    </div>
    {error && <p className="settings-feedback error" role="alert">{error}</p>}
  </section>;
}
