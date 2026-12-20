import { Activity } from 'lucide-react';
import type { MetricsSample, Thread } from '../../types/domain';

function MiniChart({ title, values, limit, suffix, color, start, end, compact }: { title: string; values: number[]; limit?: number; suffix: string; color: string; start: string; end: string; compact: boolean }) {
  const width = 300;
  const height = 94;
  const left = 26;
  const right = 8;
  const top = 10;
  const bottom = 18;
  const effectiveLimit = limit !== undefined && limit > 0 ? limit : undefined;
  const maxValue = Math.max(...values, effectiveLimit ?? 0, 10) * 1.12;
  const points = values.map((value, index) => {
    const x = left + index / Math.max(1, values.length - 1) * (width - left - right);
    const y = top + (height - top - bottom) * (1 - value / maxValue);
    return `${x},${y}`;
  }).join(' ');
  const overLimit = effectiveLimit !== undefined && values.at(-1)! >= effectiveLimit;
  const stroke = overLimit ? 'var(--danger)' : color;
  const limitY = effectiveLimit === undefined ? null : top + (height - top - bottom) * (1 - effectiveLimit / maxValue);

  return (
    <section className="chart-panel">
      <div className="chart-head"><span>{title}</span><span className="mono" style={{ color: stroke }}>{values.at(-1)}{suffix}</span></div>
      <svg viewBox={`0 0 ${width} ${height}`} className="mini-chart" role="img" aria-label={`${title}趋势图`}>
        {[0, 0.5, 1].map((fraction) => {
          const y = top + fraction * (height - top - bottom);
          return <line key={fraction} x1={left} x2={width - right} y1={y} y2={y} stroke="var(--border-subtle)" />;
        })}
        {limitY !== null && <line x1={left} x2={width - right} y1={limitY} y2={limitY} stroke="var(--danger)" strokeDasharray="4 3" />}
        <polyline points={points} fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {!compact && <><text x={left} y={height - 3} fill="var(--text-tertiary)" fontSize="9">{start}</text><text x={width - right} y={height - 3} textAnchor="end" fill="var(--text-tertiary)" fontSize="9">{end}</text></>}
      </svg>
    </section>
  );
}

export function MetricsCharts({ thread, samples, compact = false }: { thread?: Thread; samples?: MetricsSample[]; compact?: boolean }) {
  if (!thread) return <div className="empty-state">选择诊断任务查看指标</div>;
  const cpu = samples?.length ? samples.map((sample) => sample.cpuPercent) : thread.metricsProfile.cpuSeries;
  const memory = samples?.length ? samples.map((sample) => sample.memoryMi) : thread.metricsProfile.memorySeries;
  const errors = samples?.length ? samples.map((sample) => sample.errorPercent) : thread.metricsProfile.errorSeries;
  const hasErrors = thread.metricsProfile.errorAvailable !== false && errors.length > 0;
  if (!cpu.length && !memory.length && !hasErrors) return <div className={compact ? 'resource-empty' : 'empty-state'}>此任务暂无指标采样</div>;
  const label = (sample: MetricsSample | undefined, fallback: string | undefined) => sample ? new Date(sample.timestamp).toLocaleTimeString('en-GB') : fallback ?? '';
  const axis = { start: label(samples?.[0], thread.metricsProfile.labels[0]), end: label(samples?.at(-1), thread.metricsProfile.labels.at(-1)), compact };
  return <section className={compact ? 'metrics-compact' : undefined}><div className="inspector-caption"><Activity size={12} /> Prometheus 指标</div>
    <div className="metric-plots">
      {cpu.length > 0 && <MiniChart {...axis} title={compact ? 'CPU' : 'CPU 使用率'} values={cpu} limit={90} suffix="%" color="var(--accent)" />}
      {memory.length > 0 && <MiniChart {...axis} title={compact ? '内存' : '内存工作集'} values={memory} limit={thread.metricsProfile.limitMi > 0 ? thread.metricsProfile.limitMi : undefined} suffix="MiB" color="var(--warning)" />}
      {hasErrors
        ? <MiniChart {...axis} title="HTTP 5xx" values={errors} limit={10} suffix="%" color="var(--danger)" />
        : <div className="metric-plot-empty"><strong>HTTP 5xx</strong><span>非 HTTP 工作负载或暂无请求错误率采样</span></div>}
    </div></section>;
}
