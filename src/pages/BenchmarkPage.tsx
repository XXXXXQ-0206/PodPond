import { Activity, Download, FlaskConical, RefreshCw } from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { Button } from '../components/shared/Button';
import { ConsoleContext } from '../state/ConsoleContext';
import type { LiveBenchmarkMetrics } from '../types/domain';
import report from '../data/diagnostic-benchmark.json';

const { samples, environment, generatedAt, comparison } = report;
const timingColumns = [
  ['admissionMs', '告警接收与分流'],
  ['proposalMs', '告警至待审提案'],
  ['approvalToVerificationMs', '批准至健康复查'],
  ['alertToVerificationMs', '告警至健康复查'],
] as const;
const received = samples.reduce((total, sample) => total + sample.received, 0);
const filtered = samples.reduce((total, sample) => total + sample.filtered, 0);
const diagnoses = samples.reduce((total, sample) => total + sample.diagnostics, 0);
const rate = 100 * filtered / received;
const times = samples.map(sample => sample.alertToVerificationMs);
const orderedTimes = [...times].sort((a, b) => a - b);
const p50 = orderedTimes[Math.ceil(orderedTimes.length * 0.5) - 1];
const p95 = orderedTimes[Math.ceil(orderedTimes.length * 0.95) - 1];
const mean = (key: (typeof timingColumns)[number][0]) =>
  samples.reduce((total, sample) => total + sample[key], 0) / samples.length;
const count = new Intl.NumberFormat('zh-CN');
const measuredAt = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(generatedAt));

function formatTiming(milliseconds: number) {
  return milliseconds >= 1000 ? `${(milliseconds / 1000).toFixed(2)} s` : `${milliseconds.toFixed(0)} ms`;
}

const comparisons = [
  ['P95 链路耗时', `${formatTiming(comparison.podpond.p95Ms)}（含独立 Worker 进程与审批复查）`, `${formatTiming(comparison.baseline.p95Ms)}（进程内回环桩）`, '同一批 64 条告警输入；PodPond 含独立 Go Worker 与健康复查，对照组仅统计进程内桩调用'],
  ['单批次平均 Token 消耗', `${count.format(Math.round(comparison.podpond.meanTokens))} tok`, `${count.format(Math.round(comparison.baseline.meanTokens))} tok`, 'Fast Path 拦截 + Spill 日志压缩对比无拦截全量日志输入'],
  ['噪音告警拦截率', `${comparison.podpond.filterRatePct.toFixed(2)}%（${filtered}/${received}）`, `${comparison.baseline.filterRatePct.toFixed(2)}%（${count.format(Math.round(comparison.baseline.meanDiagnostics))} 次观测/批）`, '采用相同 64 条混合告警输入与集群观测适配器'],
  ['并发级联根因命中', comparison.podpond.cascadeMatch, comparison.baseline.cascadeMatch, 'order-api 异常叠加 redis-store 0 就绪故障场景'],
];

function downloadReport(live?: LiveBenchmarkMetrics) {
  const payload = live ? { ...report, liveRuntime: live } : report;
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `podpond-benchmark-${generatedAt.slice(0, 10)}.json`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const RULE_LABELS: Record<string, string> = {
  duplicate: '重复告警去重',
  resolved_notification: '解除通知抑制',
  monitoring_noise: 'Watchdog/噪音',
  namespace_scope: '范围外命名空间',
  stale_notification: '过期通知',
};

const POLICY_LABELS: Record<string, string> = {
  manual: '手动审批',
  scheduled: '待定时自动复核',
  reviewing: '模型复核中',
  manual_approved: '人工批准',
  auto_approved: '模型自动批准',
  auto_rejected_fallback: '模型拒绝降级',
  fallback_manual: '超时/离线降级',
  locked_manual: '人工接管锁定',
};

export function BenchmarkPage() {
  const context = useContext(ConsoleContext);
  const canLoadLive = Boolean(context && !context.isMock && context.api.getLiveBenchmark);
  const [live, setLive] = useState<LiveBenchmarkMetrics>();
  const [liveError, setLiveError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  async function refreshLive() {
    const loader = context?.api.getLiveBenchmark?.bind(context.api);
    if (!loader || context?.isMock) return;
    setRefreshing(true);
    setLiveError('');
    try {
      setLive(await loader());
    } catch {
      setLiveError('暂无法获取控制面实时运行统计。');
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    if (!canLoadLive) {
      setLive(undefined);
      return;
    }
    let active = true;
    void context?.api.getLiveBenchmark?.().then(
      data => { if (active) setLive(data); },
      () => { if (active) setLiveError('暂无法获取控制面实时运行统计。'); },
    );
    return () => { active = false; };
  }, [canLoadLive, context?.api]);

  const chartCeiling = Math.max(...times) * 1.1;
  const liveSamples = live?.latency.recentSamples ?? [];
  const liveCeiling = Math.max(100, ...liveSamples.map(s => s.durationMs)) * 1.15;

  return <>
    <header className="page-header">
      <div><h1 className="page-title">实验对比</h1><div className="page-subtitle">实时控制面统计与隔离链路基准</div></div>
      <span className="grow" />
      {canLoadLive && (
        <Button icon={<RefreshCw size={14} />} disabled={refreshing} onClick={() => void refreshLive()}>
          {refreshing ? '刷新中…' : '刷新实时统计'}
        </Button>
      )}
      <Button icon={<Download size={14} />} onClick={() => downloadReport(live)}>导出数据</Button>
    </header>
    <div className="page-scroll benchmark-scroll">
      {canLoadLive && (
        <section className="panel live-benchmark-panel" aria-label="实时运行统计">
          <header className="panel-head benchmark-run-header">
            <h2 className="panel-title"><Activity size={14} aria-hidden="true" />控制面实时运行统计</h2>
            <span className="badge healthy">{live ? `实时统计 · ${live.summary.totalThreads} 个事务` : '加载中'}</span>
          </header>
          <div className="panel-body">
            {liveError && <p className="action-error" role="alert">{liveError}</p>}
            {live && (
              <>
                <div className="content-grid two" style={{ marginBottom: 12 }}>
                  <div>
                    <div className="muted" style={{ fontSize: 12 }}>实时诊断耗时 P95（P50 {formatTiming(live.latency.p50Ms)}）</div>
                    <div className="stat-value" style={{ fontSize: 24, margin: '4px 0' }}>{formatTiming(live.latency.p95Ms)}</div>
                    <p className="muted" style={{ fontSize: 12 }}>
                      共 {live.latency.diagnosticCount} 次已完成诊断 · 均值 {formatTiming(live.latency.meanMs)}
                      {live.latency.proposalE2EMeanMs > 0 ? ` · 提案闭环均值 ${formatTiming(live.latency.proposalE2EMeanMs)}` : ''}
                    </p>
                  </div>
                  <div>
                    <div className="muted" style={{ fontSize: 12 }}>Fast Path 实时拦截与 Token 消耗</div>
                    <div className="stat-value" style={{ fontSize: 24, margin: '4px 0' }}>{live.summary.filterRatePct.toFixed(1)}%</div>
                    <p className="muted" style={{ fontSize: 12 }}>
                      拦截 <strong>{live.summary.suppressedCount}</strong> / {live.summary.rawAlertCount} 条告警 ·
                      累计 <strong>{count.format(live.summary.totalTokens)}</strong> tok（均值 {live.summary.meanTokensPerThread} tok/事务）
                    </p>
                  </div>
                </div>
                {liveSamples.length > 0 && (
                  <div className="benchmark-samples" aria-label="近期事务耗时趋势" style={{ marginBottom: 10 }}>
                    {liveSamples.map(sample => (
                      <div
                        className="benchmark-sample"
                        key={sample.threadId}
                        title={`${sample.target || sample.alertName} · ${formatTiming(sample.durationMs)} · ${sample.tokens} tok`}
                        style={{ height: `${Math.max(10, 100 * sample.durationMs / liveCeiling)}%` }}
                      />
                    ))}
                  </div>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
                  {Object.entries(live.suppressionByRule).map(([rule, num]) => (
                    <span className="badge info" key={rule}>{RULE_LABELS[rule] ?? rule}: {num}</span>
                  ))}
                  {Object.entries(live.policyMix).map(([modeKey, num]) => (
                    <span className="badge warning" key={modeKey}>{POLICY_LABELS[modeKey] ?? modeKey}: {num}</span>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>
      )}
      <section className="panel" aria-label="隔离实验来源">
        <header className="panel-head benchmark-run-header">
          <h2 className="panel-title"><FlaskConical size={14} aria-hidden="true" />故障处理链路</h2>
          <span className="badge info">隔离测试</span>
        </header>
        <div className="panel-body benchmark-run-info">
          <p>{samples.length} 次独立重复 · {environment.system} {environment.architecture} · <time dateTime={generatedAt}>{measuredAt}</time></p>
          <p className="muted">通过回环接口测量告警分流、诊断、审批与复查。每次使用临时数据库、固定模型回复和模拟工作负载，收到提案后自动提交审批。</p>
        </div>
      </section>
      <div className="content-grid two benchmark-detail">
        <section className="panel benchmark-stat" aria-label="告警至健康复查时间">
          <header className="panel-head"><h2 className="panel-title">告警至健康复查</h2><span className="mono muted">P95 · P50 {formatTiming(p50)}</span></header>
          <div className="panel-body">
            <div className="stat-value">{formatTiming(p95)}</div>
            <p className="benchmark-metric-note muted">从发送 Webhook 到读取健康复查结果（均值 {formatTiming(mean('alertToVerificationMs'))}），含自动审批和本地轮询。</p>
            <div className="benchmark-samples" aria-hidden="true">
              {times.map((duration, index) => <div className="benchmark-sample" key={index}
                title={`第 ${index + 1} 次 · ${formatTiming(duration)}`}
                style={{ height: `${100 * duration / chartCeiling}%` }} />)}
            </div>
          </div>
        </section>
        <section className="panel benchmark-stat" aria-label="Fast Path 告警拦截率">
          <header className="panel-head"><h2 className="panel-title">Fast Path 告警拦截率</h2></header>
          <div className="panel-body">
            <div className="stat-value">{rate.toFixed(1)}%</div>
            <p className="benchmark-metric-note muted">收到 {count.format(received)} 条告警。每批混合重复告警、范围外告警和监控信号。</p>
            <div className="bar-track benchmark-filter-track" aria-hidden="true">
              <div className="bar-fill" style={{ width: `${rate}%`, background: 'var(--accent)' }} />
            </div>
            <p className="benchmark-metric-note"><strong>{count.format(filtered)}</strong> 条拦截 · <strong>{count.format(diagnoses)}</strong> 项诊断 · 分流均值 {formatTiming(mean('admissionMs'))} · 审批复查均值 {formatTiming(mean('approvalToVerificationMs'))}</p>
          </div>
        </section>
      </div>
      <section className="panel">
        <header className="panel-head"><h2 className="panel-title">单 ReAct Agent 隔离实测对照</h2><span className="badge info">固定模型 · 仿真对照</span></header>
        <div className="panel-body"><p className="muted">{comparison.methodology}</p></div>
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th scope="col">指标</th><th scope="col">PodPond</th><th scope="col">单 ReAct Agent（对照组）</th><th scope="col">对照条件</th></tr></thead>
          <tbody>{comparisons.map(([metric, podpondVal, baselineVal, conditions]) => <tr key={metric}>
            <td>{metric}</td><td className="mono">{podpondVal}</td><td className="mono">{baselineVal}</td><td>{conditions}</td>
          </tr>)}</tbody>
        </table></div>
      </section>
      <details className="panel benchmark-raw">
        <summary>查看每轮数据</summary>
        <div className="table-wrap"><table className="data-table">
          <thead><tr><th scope="col">轮次</th>{timingColumns.map(([key, title]) => <th key={key} scope="col">{title}</th>)}</tr></thead>
          <tbody>{samples.map((sample, index) => <tr key={index}>
            <td className="mono">{index + 1}</td>
            {timingColumns.map(([key]) => <td key={key} className="mono">{sample[key].toFixed(1)} ms</td>)}
          </tr>)}</tbody>
        </table></div>
      </details>
    </div>
  </>;
}
