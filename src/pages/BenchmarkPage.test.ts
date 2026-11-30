// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import report from '../data/diagnostic-benchmark.json';
import { ConsoleContext, type ConsoleContextValue } from '../state/ConsoleContext';
import { BenchmarkPage } from './BenchmarkPage';

it('renders the measured count, comparison baseline and per-run data from the benchmark report', () => {
  const document = new DOMParser().parseFromString(renderToStaticMarkup(createElement(BenchmarkPage)), 'text/html');
  const [comparison, samples] = [...document.querySelectorAll('table')];
  const baseline = [...comparison.tBodies[0].rows].map(row => row.cells[2].textContent);
  const filtered = report.samples.reduce((total, sample) => total + sample.filtered, 0);

  expect(baseline.some(cell => cell?.includes('tok'))).toBe(true);
  expect(baseline.every(cell => cell !== '待测')).toBe(true);
  expect(samples.tBodies[0].rows).toHaveLength(report.samples.length);
  expect(document.body.textContent).toContain(`${filtered.toLocaleString('zh-CN')} 条拦截`);
  expect(document.body.textContent).toContain('固定模型回复');
  expect(document.body.textContent).toContain(report.comparison.methodology);
});

it('renders live runtime benchmark statistics when connected to control plane API', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const getLiveBenchmark = vi.fn(async () => ({
    generatedAt: '2026-11-27T12:00:00Z',
    summary: {
      rawAlertCount: 25, suppressedCount: 20, filterRatePct: 80.0,
      totalThreads: 5, resolvedThreads: 4, pendingApprovals: 1,
      totalProposals: 3, totalTokens: 1200, meanTokensPerThread: 240.0, httpRequests: 48,
    },
    latency: {
      diagnosticCount: 5, p50Ms: 310, p95Ms: 890, meanMs: 420, proposalE2EMeanMs: 1120,
      recentSamples: [{ threadId: 'T-1', target: 'order-api', alertName: 'OOM', status: 'resolved', durationMs: 310, tokens: 240, createdAt: '2026-11-27T12:00:00Z' }],
    },
    suppressionByRule: { duplicate: 14, resolved_notification: 6 },
    policyMix: { auto_approved: 2, manual: 1 },
  }));
  const ctx = {
    isMock: false,
    api: { getLiveBenchmark },
  } as unknown as ConsoleContextValue;
  try {
    await act(async () => {
      root.render(createElement(ConsoleContext.Provider, { value: ctx }, createElement(BenchmarkPage)));
    });
    expect(getLiveBenchmark).toHaveBeenCalled();
    expect(host.textContent).toContain('控制面实时运行统计');
    expect(host.textContent).toContain('80.0%');
    expect(host.textContent).toContain('890 ms');
    expect(host.textContent).toContain('重复告警去重: 14');
    expect(host.textContent).toContain('模型自动批准: 2');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
