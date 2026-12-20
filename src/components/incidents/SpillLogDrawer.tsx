import { Database, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SpillLogPage } from '../../types/domain';
import { hideSessionIds, podDisplayName, sanitizeDisplayText } from '../../types/presentation';
import type { SuperAIOpsApi } from '../../services/apiClient';
import { Button } from '../shared/Button';
import { useModalFocus } from '../shared/useModalFocus';

export function SpillLogDrawer({ refId, api, onClose }: { refId: string; api: SuperAIOpsApi; onClose: () => void }) {
  const [pager, setPager] = useState<{ refId: string; trail: (string | undefined)[] }>({ refId, trail: [undefined] });
  const [spill, setSpill] = useState<SpillLogPage | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const dialog = useModalFocus(onClose);
  const logViewport = useRef<HTMLDivElement>(null);
  const trail = pager.refId === refId ? pager.trail : [undefined];
  const cursor = trail.at(-1);

  function changePage(nextTrail: (string | undefined)[]) {
    logViewport.current?.focus();
    if (logViewport.current) logViewport.current.scrollTop = 0;
    setSpill(null);
    setPager({ refId, trail: nextTrail });
  }

  useEffect(() => {
    let active = true;
    setSpill(null);
    setError('');
    api.getSpillLog(refId, cursor).then(page => { if (active) setSpill(page); }).catch(cause => {
      if (active) setError(cause instanceof Error && /请.*登录/.test(cause.message) ? '请登录后重新读取日志。' : '读取日志失败');
    });
    return () => { active = false; };
  }, [api, refId, cursor, attempt]);

  return <div className="drawer-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <aside ref={dialog} className="drawer" role="dialog" aria-modal="true" aria-label="原始容器日志">
      <header className="drawer-head">
        <div><div className="trace-role"><Database size={16} /><strong>原始容器日志</strong></div>
          {spill && <div className="drawer-meta">{podDisplayName({ name: spill.podName })} · {spill.totalLines.toLocaleString()} 行</div>}
        </div>
        <Button aria-label="关闭原始日志" onClick={onClose} icon={<X size={16} />} />
      </header>
      <div ref={logViewport} className="drawer-body" tabIndex={0} aria-label="原始日志内容">
        {error && <div role="alert" className="empty-state">{error}<Button onClick={() => setAttempt(value => value + 1)}>重新读取</Button></div>}
        {!error && !spill && <p role="status">正在读取日志…</p>}
        {spill && !spill.lines.length && <p>此页暂无日志</p>}
        {spill?.lines.map(line => <div className={'log-line' + (line.highlight ? ' highlight' : '')} key={line.number}>
          <span className="muted">{line.number}</span><span>{hideSessionIds(line.timestamp)}</span>
          <strong className={'log-level ' + line.level.toLowerCase()}>{line.level}</strong><code>{sanitizeDisplayText(line.text)}</code>
        </div>)}
      </div>
      <footer className="drawer-head"><Button disabled={!spill || trail.length < 2} onClick={() => changePage(trail.slice(0, -1))}>上一页</Button>
        <span className="mono">第 {trail.length} 页{spill?.lines.length ? ' · ' + spill.lines[0].number + '–' + spill.lines.at(-1)?.number + ' 行' : ''}</span>
        <Button disabled={!spill?.nextCursor} onClick={() => changePage([...trail, spill?.nextCursor])}>下一页</Button></footer>
    </aside>
  </div>;
}
