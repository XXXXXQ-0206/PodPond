import { Code2, Download, History, RefreshCw, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useConsole } from '../../state/ConsoleContext';
import { Button } from '../shared/Button';
import { useModalFocus } from '../shared/useModalFocus';
import type { PodStatus, SpillLogLine } from '../../types/domain';
import { hideSessionIds, podDisplayName } from '../../types/presentation';

type LevelFilter = 'ALL' | 'WARN' | 'ERROR';

export function PodLogDialog({ pod, onClose }: { pod: PodStatus; onClose: () => void }) {
  const { state: { snapshot }, connection, api, isMock } = useConsole();
  const dialog = useModalFocus(onClose);
  const viewport = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [previous, setPrevious] = useState(false);
  const [search, setSearch] = useState('');
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('ALL');
  const [requestId, setRequestId] = useState(0);
  const [read, setRead] = useState<{
    requestId: number; name: string; previous: boolean; lines?: SpillLogLine[]; previousUnavailable?: boolean; error?: string;
  }>();
  const activeRead = read?.name === pod.name && read?.previous === previous ? read : undefined;
  const rawLines = isMock && !previous ? snapshot.podLogs?.[pod.name] : activeRead?.lines;
  const loading = !(isMock && !previous) && activeRead?.requestId !== requestId;
  const current = snapshot.pods.find(item => item.name === pod.name && item.namespace === pod.namespace);
  const name = podDisplayName(current ?? pod, snapshot.pods);
  const filteredLines = useMemo(() => {
    if (!rawLines) return undefined;
    const needle = search.trim().toLowerCase();
    return rawLines.filter(line => {
      if (levelFilter === 'WARN' && !['WARN', 'WARNING', 'ERROR', 'FATAL'].includes(line.level.toUpperCase())) return false;
      if (levelFilter === 'ERROR' && !['ERROR', 'FATAL'].includes(line.level.toUpperCase())) return false;
      if (!needle) return true;
      return `${line.timestamp} ${line.level} ${line.text}`.toLowerCase().includes(needle);
    });
  }, [rawLines, search, levelFilter]);
  const lastNumber = filteredLines?.at(-1)?.number;
  useEffect(() => {
    if (follow && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [lastNumber, follow]);
  useEffect(() => {
    if (isMock && !previous) return;
    let active = true;
    const targetName = pod.name;
    void api.getPodLogs(targetName, { previous }).then(({ lines, previousUnavailable, unavailable }) => {
      if (active) {
        setRead({
          requestId,
          name: targetName,
          previous,
          lines,
          previousUnavailable: Boolean(previousUnavailable || unavailable === 'previous_not_found'),
        });
      }
    }, error => {
      if (active) setRead({
        requestId, name: targetName, previous,
        error: error instanceof Error && /请.*登录/.test(error.message)
          ? '请重新登录后读取容器日志。'
          : '无法读取容器日志，请刷新重试。',
      });
    });
    return () => { active = false; };
  }, [api, isMock, pod.name, previous, requestId]);

  function exportLogs() {
    if (!filteredLines?.length) return;
    const body = filteredLines.map(line => `[${line.timestamp}] ${line.level}: ${hideSessionIds(line.text)}`).join('\n');
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${pod.name}${previous ? '-previous' : ''}.log`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <div className="drawer-backdrop centered" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialog} className="dialog panel pod-log-dialog" role="dialog" aria-modal="true" aria-label={name + ' 容器日志'}>
      <header className="panel-head">
        <span className="trace-role"><Code2 size={14} />{name} · {previous ? '上次退出容器日志 (--previous)' : '容器日志'}</span>
        <Button aria-label="关闭日志" onClick={onClose} icon={<X size={14} />} />
      </header>
      <div className="pod-log-toolbar">
        <details><summary>实例详情</summary>
          <code>{hideSessionIds(pod.namespace + '/' + pod.name)}</code> · <code>{hideSessionIds((current ?? pod).image)}</code>
        </details>
        <label className="pod-log-search">
          <Search size={12} />
          <input type="search" aria-label="搜索容器日志" placeholder="过滤关键词" value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        <select aria-label="日志级别过滤" value={levelFilter} onChange={e => setLevelFilter(e.target.value as LevelFilter)}>
          <option value="ALL">全部级别</option>
          <option value="WARN">WARN 及以上</option>
          <option value="ERROR">仅 ERROR / FATAL</option>
        </select>
        <span className="grow" />
        <Button aria-pressed={previous} icon={<History size={13} />} onClick={() => { setPrevious(v => !v); setRequestId(id => id + 1); }}>
          {previous ? '查看当前容器' : '上次崩溃容器'}
        </Button>
        {(!isMock || previous) && <Button icon={<RefreshCw size={13} />} disabled={loading} onClick={() => setRequestId(id => id + 1)}>刷新日志</Button>}
        <Button icon={<Download size={13} />} disabled={!filteredLines?.length} onClick={exportLogs}>导出 .log</Button>
        <label><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} /> 自动滚动</label>
      </div>
      <div ref={viewport} className="pod-log-body" tabIndex={0} aria-label="容器日志内容">
        {!loading && activeRead?.error && <span role="alert" className="action-error">{activeRead.error}</span>}
        {!loading && activeRead?.previousUnavailable && <span className="muted">该 Pod 暂无已终止的前一实例容器日志。</span>}
        {!filteredLines?.length && !activeRead?.error && !activeRead?.previousUnavailable && (
          <span className="muted">{isMock && !previous ? '等待该 Pod 的日志…' : loading ? '正在读取日志…' : rawLines?.length ? '没有匹配筛选条件的日志行' : '暂无近期日志'}</span>
        )}
        {filteredLines?.map(line => <div className="pod-log-line" key={line.number}>
          <span className="muted">{hideSessionIds(line.timestamp)}</span><strong className={'log-level ' + line.level.toLowerCase()}>{line.level}</strong><span>{hideSessionIds(line.text)}</span>
        </div>)}
      </div>
      <footer className="pod-log-toolbar">
        <span>{previous ? '上一崩溃实例日志' : isMock ? current ? connection === 'connected' ? '日志流已连接' : '等待日志流连接' : 'Pod 已移除，日志流已结束' : '近期容器日志'}</span>
        <span className="grow" /><span>{filteredLines?.length ?? 0}{rawLines && filteredLines && filteredLines.length !== rawLines.length ? ` / ${rawLines.length}` : ''} 行</span>
      </footer>
    </section>
  </div>;
}
