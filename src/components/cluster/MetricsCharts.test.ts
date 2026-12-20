// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { initialSnapshot } from '../../services/mockData';
import type { Thread } from '../../types/domain';
import { MetricsCharts } from './MetricsCharts';

it('renders CPU and memory plots for non-HTTP workloads while marking HTTP 5xx unavailable', () => {
  const thread: Thread = {
    ...initialSnapshot.threads[0],
    target: 'redis-store',
    metricsProfile: {
      cpuSeries: [12, 18, 15],
      memorySeries: [64, 72, 68],
      errorSeries: [],
      errorAvailable: false,
      limitMi: 256,
      labels: ['10:00', '10:01', '10:02'],
    },
  };
  const html = renderToStaticMarkup(createElement(MetricsCharts, { thread }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.querySelectorAll('.metric-plots svg')).toHaveLength(2);
  expect(doc.querySelector('.metric-plot-empty')).not.toBeNull();
  expect(doc.body.textContent).toContain('CPU 使用率');
  expect(doc.body.textContent).toContain('内存工作集');
  expect(doc.body.textContent).toContain('非 HTTP 工作负载或暂无请求错误率采样');
});

it('treats limitMi <= 0 as no memory limit without painting healthy memory series danger or drawing a 0 threshold line', () => {
  const thread: Thread = {
    ...initialSnapshot.threads[0],
    target: 'worker-no-limit',
    metricsProfile: {
      cpuSeries: [10, 20],
      memorySeries: [45, 52],
      errorSeries: [],
      errorAvailable: false,
      limitMi: 0,
      labels: ['10:00', '10:01'],
    },
  };
  const html = renderToStaticMarkup(createElement(MetricsCharts, { thread }));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const charts = doc.querySelectorAll('.chart-panel');
  const memChart = charts[1]!;
  expect(memChart.textContent).toContain('52MiB');
  expect(memChart.querySelector('line[stroke-dasharray]')).toBeNull();
  expect(memChart.querySelector('polyline')?.getAttribute('stroke')).toBe('var(--warning)');
});
