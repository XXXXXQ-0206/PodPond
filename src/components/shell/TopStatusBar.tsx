import { useConsole } from '../../state/ConsoleContext';
import { isPodReady } from '../../types/pod';
import { DISPLAY_NAMESPACE, displayNamespace } from '../../types/presentation';
import { PodPondLogo } from '../PodPondLogo';

export function TopStatusBar() {
  const { connection, isMock, state: { snapshot } } = useConsole();
  const logoStatus = snapshot.threads.some(thread => thread.status === 'pending_approval') ? 'pending' :
    snapshot.threads.some(thread => thread.status === 'running') ? 'diagnosing' : 'healthy';
  const readyPods = snapshot.pods.filter(isPodReady).length;
  const activeNamespace = displayNamespace(snapshot.pods[0]?.namespace ?? DISPLAY_NAMESPACE);
  const connectionText = { connected: '已连接', connecting: '连接中', disconnected: '已断开' }[connection];

  return (
    <header className="topbar">
      <PodPondLogo status={logoStatus} />
      <span className="grow" />
      <span className="top-status" title="事件流状态">
        <span className={'status-dot ' + (connection === 'connected' ? '' : 'warning-dot')} />
        <span>{isMock ? '模拟' : '实时'} · {connectionText}</span>
      </span>
      <span className="top-status" title={`K3s · ${activeNamespace} · RBAC 受控`}>
        {activeNamespace} · {readyPods} 就绪
      </span>
    </header>
  );
}
