import { useState, type ReactNode } from 'react';
import { Boxes, Cpu, Keyboard, KeyRound, Palette, ShieldCheck, Sparkles } from 'lucide-react';
import { ModelProfiles } from '../components/settings/ModelProfiles';
import { PromptOptimizerSettings } from '../components/settings/PromptOptimizerSettings';
import { AuthorizationSettings } from '../components/settings/AuthorizationSettings';
import { NotificationSettings } from '../components/settings/NotificationSettings';
import { ControlPlaneSettings } from '../components/settings/ControlPlaneSettings';
import { McpSettings } from '../components/settings/McpSettings';
import { BrandSettings } from '../components/settings/BrandSettings';
import { useInspectEnabled, setInspectEnabled } from '../components/settings/inspectPreference';
import { Button } from '../components/shared/Button';
import { StatusBadge } from '../components/shared/StatusBadge';
import { useConsole, type SettingsGroupId } from '../state/ConsoleContext';
import { DISPLAY_NAMESPACE } from '../types/presentation';
import '../components/settings/settings.css';

const groups = [
  { id: 'models', label: '模型与 API', icon: KeyRound },
  { id: 'prompts', label: '提示词优化', icon: Sparkles },
  { id: 'agents', label: 'Agent 运行', icon: Cpu },
  { id: 'policy', label: '审批策略', icon: ShieldCheck },
  { id: 'integrations', label: '集群与 MCP', icon: Boxes },
  { id: 'developer', label: '快捷键与开发工具', icon: Keyboard },
  { id: 'brand', label: '品牌与头像', icon: Palette },
] as const;

function SettingsGroup({ heading, children }: { heading: string; children: ReactNode }) {
  return <section className="settings-section" aria-labelledby="settings-group-heading">
    <div className="settings-section-heading"><h2 id="settings-group-heading">{heading}</h2></div>
    <div className="settings-card">{children}</div>
  </section>;
}

function SettingsRow({ label, detail, children }: { label: string; detail?: ReactNode; children: ReactNode }) {
  return <div className="settings-row settings-group-row">
    <div className="settings-description"><h3>{label}</h3>{detail && <p>{detail}</p>}</div>
    <div className="settings-value">{children}</div>
  </div>;
}

export function SettingsPage() {
  const { isMock, connection, setPage, controlPlane, state, settingsGroup, setSettingsGroup } = useConsole();
  const capabilities = state.snapshot.capabilities;
  const inspect = useInspectEnabled();
  const api = window.modelApi;
  const desktop = window.podpondDesktop ?? window.superAiopsDesktop;
  const plane = desktop?.controlPlane;
  const mcp = desktop?.mcp;
  const [localGroup, setLocalGroup] = useState<SettingsGroupId>('models');
  const group = settingsGroup ?? localGroup;
  const selectGroup = setSettingsGroup ?? setLocalGroup;
  const heading = groups.find(item => item.id === group)?.label ?? '';
  const connectionLabel = { connecting: '连接中', connected: '已连接', disconnected: '连接中断' }[connection];

  return <div className="settings-view settings-layout">
    <nav className="settings-nav" aria-label="设置分组">
      <h1>设置</h1>
      {groups.map(({ id, label, icon: Icon }) => <button type="button" key={id} className="settings-nav-button"
        aria-pressed={group === id} onClick={() => selectGroup(id)}><Icon size={15} /><span>{label}</span></button>)}
    </nav>
    <main className="settings-scroll">
      <div className="settings-column">
        {group === 'models' && (api ? <ModelProfiles api={api} /> : <SettingsGroup heading={heading}>
          <SettingsRow label="模型配置" detail="桌面客户端可管理模型与 API 密钥。">
            <StatusBadge tone="info">浏览器预览</StatusBadge>
          </SettingsRow>
        </SettingsGroup>)}
        {group === 'prompts' && <PromptOptimizerSettings />}
        {group === 'agents' && <SettingsGroup heading={heading}>
          <SettingsRow label="Router 会话" detail="全局事务调度">单一常驻会话</SettingsRow>
          <SettingsRow label="运行时" detail={isMock ? '本机模拟事件源' : '配置的 REST 与 SSE 事件源'}>
            <StatusBadge tone={connection === 'connected' ? 'healthy' : 'warning'}>{connectionLabel}</StatusBadge>
          </SettingsRow>
          <SettingsRow label="多智能体诊断" detail="协同排查、只读工具和任务恢复">
            <StatusBadge tone={capabilities?.normaWorker ? 'healthy' : 'info'}>{capabilities?.normaWorker ? '已启用' : '未启用'}</StatusBadge>
          </SettingsRow>
        </SettingsGroup>}
        {group === 'policy' && <>
          <AuthorizationSettings />
          <NotificationSettings />
          <SettingsGroup heading="安全边界与审计">
            {isMock ? <>
              <SettingsRow label="低危自动执行" detail="无状态服务扩容，且目标副本数在 1 至 5 之间">策略校验</SettingsRow>
              <SettingsRow label="高危变更" detail="镜像回滚、资源限额变更、有状态依赖恢复">依上述权限分级执行</SettingsRow>
            </> : <SettingsRow label="集群操作权限">{capabilities?.remediationApproval ? '只读观测与隔离执行器审批修复' : capabilities?.scaleApproval ? '只读观测与审批扩容' : '只读'}</SettingsRow>}
            <SettingsRow label="策略与审计" detail={isMock ? '当前为模拟策略' : '观测与权限变更全量审计'}>
              <Button type="button" onClick={() => setPage('audit')}>打开审计</Button>
            </SettingsRow>
          </SettingsGroup>
        </>}
        {group === 'integrations' && <>
          {plane && <ControlPlaneSettings key={controlPlane?.config?.apiUrl ?? 'local'} bridge={plane} />}
          <SettingsGroup heading={heading}>
          <SettingsRow label="K3s" detail={<code>{DISPLAY_NAMESPACE}</code>}>
            <StatusBadge tone="info">{isMock ? '模拟集群' : '服务端接入'}</StatusBadge>
          </SettingsRow>
          <SettingsRow label="MCP 工具提供方">
            <StatusBadge tone={mcp ? 'healthy' : 'info'}>{mcp ? '已启用（仅限只读检查）' : '仅桌面端支持'}</StatusBadge>
          </SettingsRow>
          </SettingsGroup>
          {mcp && <McpSettings bridge={mcp} />}
        </>}
        {group === 'developer' && <SettingsGroup heading={heading}>
          <div className="settings-row settings-group-row">
            <div className="settings-description"><h3 id="inspect-name">组件检查器</h3></div>
            <button type="button" className="settings-switch" data-inspect-controls="" role="switch"
              aria-labelledby="inspect-name" aria-checked={inspect}
              onClick={() => setInspectEnabled(!inspect)}><span /></button>
          </div>
          <SettingsRow label="切换组件检查器"><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>X</kbd></SettingsRow>
          <SettingsRow label="退出组件检查器"><kbd>Esc</kbd></SettingsRow>
        </SettingsGroup>}
        {group === 'brand' && <BrandSettings />}
      </div>
    </main>
  </div>;
}
