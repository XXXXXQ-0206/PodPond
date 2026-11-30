import { ListFilter } from 'lucide-react';
import type { ConsoleSnapshot } from '../../types/domain';
import { RoleAvatar } from '../brand/RoleAvatar';

export function FastPathFunnel({ snapshot, onOpen }: { snapshot: ConsoleSnapshot; onOpen: () => void }) {
  const active = snapshot.threads.filter((thread) => thread.status !== 'resolved').length;
  return (
    <div className="funnel">
      <div className="funnel-head"><span className="funnel-title"><RoleAvatar role="fastpath" size={18} />Fast Path 降噪漏斗</span><button className="spill-button" onClick={onOpen}><ListFilter size={13} />拦截详情</button></div>
      <div className="funnel-grid">
        <div className="funnel-metric"><div className="funnel-value">{snapshot.rawAlertCount}</div><div className="funnel-label">原始告警</div></div>
        <div className="funnel-metric"><div className="funnel-value" style={{ color: 'var(--success)' }}>{snapshot.suppressedCount}</div><div className="funnel-label">零 Token 拦截</div></div>
        <div className="funnel-metric"><div className="funnel-value" style={{ color: 'var(--accent)' }}>{active}</div><div className="funnel-label">活跃 Thread</div></div>
      </div>
    </div>
  );
}
