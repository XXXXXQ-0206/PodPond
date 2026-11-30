import { ListFilter, X } from 'lucide-react';
import type { SuppressedAlert } from '../../types/domain';
import { displayTimestamp, userFacingText } from '../../types/presentation';
import { Button } from '../shared/Button';
import { useModalFocus } from '../shared/useModalFocus';

export function SuppressedAlertsDialog({ alerts, onClose }: { alerts: SuppressedAlert[]; onClose: () => void }) {
  const dialog = useModalFocus(onClose);
  return (
    <div className="drawer-backdrop centered" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialog} className="dialog panel" role="dialog" aria-modal="true" aria-label="Fast Path 拦截记录">
        <header className="panel-head"><span className="trace-role"><ListFilter size={14} color="var(--accent)" />告警过滤记录</span><Button aria-label="关闭" onClick={onClose} icon={<X size={14} />} /></header>
        <div className="dialog-list">{alerts.map(alert => <article className="suppressed-row" key={alert.id}>
          <div className="trace-line"><span>{userFacingText(alert.alert)}</span><time className="mono muted">{displayTimestamp(alert.time)}</time></div>
          <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>{userFacingText(alert.target)} · {userFacingText(alert.reason, '符合告警过滤规则')}</div>
        </article>)}</div>
      </section>
    </div>
  );
}
