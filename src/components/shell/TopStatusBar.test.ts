// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ConsoleContext, type ConsoleContextValue } from '../../state/ConsoleContext';
import type { PodStatus } from '../../types/domain';
import { TopStatusBar } from './TopStatusBar';

const samplePods: PodStatus[] = [
  {
    name: 'order-api-1',
    deployment: 'order-api',
    namespace: 'demo-app',
    ready: '1/1',
    status: 'Running',
    restarts: 0,
    age: '2m',
    cpu: '12m',
    memory: '64Mi',
    image: 'podpond/order-api:v1',
    node: 'podpond-local',
  },
  {
    name: 'redis-1',
    deployment: 'redis-store',
    namespace: 'demo-app',
    ready: '0/1',
    status: 'Pending',
    restarts: 1,
    age: '1m',
    cpu: '2m',
    memory: '32Mi',
    image: 'redis:7.4',
    node: 'podpond-local',
  },
];

it('renders concise connection and orders-prod cluster ready count in topbar without policy pill', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const setPage = vi.fn();
  const setSettingsGroup = vi.fn();
  const ctx = {
    connection: 'connected',
    isMock: false,
    setPage,
    setSettingsGroup,
    state: {
      snapshot: {
        threads: [],
        authorizationPolicy: { mode: 'timeout_auto', timeoutSeconds: 45 },
        pods: samplePods,
      },
    },
  } as unknown as ConsoleContextValue;

  try {
    await act(async () => {
      root.render(createElement(ConsoleContext.Provider, { value: ctx }, createElement(TopStatusBar)));
    });
    expect(host.textContent).toContain('PodPond');
    expect(host.textContent).toContain('实时 · 已连接');
    expect(host.textContent).toContain('orders-prod · 1 就绪');
    expect(host.textContent).not.toContain('demo-app');
    expect(host.textContent).not.toContain('超时自动');
    expect(host.textContent).not.toContain('人工审批');
    expect(host.textContent).not.toContain('运维工作台');
    expect(host.querySelector('.topbar-policy-pill')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('uses seamless Focus outer shell, rounded main frame, unified dark side columns, and omits bottom bar', () => {
  const rootDir = process.cwd();
  const indexCss = readFileSync(resolve(rootDir, 'src/styles/index.css'), 'utf8');
  const agentCss = readFileSync(resolve(rootDir, 'src/styles/agent.css'), 'utf8');
  const settingsCss = readFileSync(resolve(rootDir, 'src/components/settings/settings.css'), 'utf8');
  const appTsx = readFileSync(resolve(rootDir, 'src/App.tsx'), 'utf8');

  expect(appTsx).not.toContain('className="statusbar"');
  expect(indexCss).not.toContain('.statusbar');
  expect(indexCss).toContain('.app-shell { display: flex; height: 100%; flex-direction: column; overflow: hidden; padding: 0 4px 4px 0; background: var(--surface-shell); }');
  expect(indexCss).toContain('border-radius: var(--surface-frame-radius);');
  expect(indexCss).toContain('box-shadow: var(--surface-frame-shadow);');
  expect(agentCss).toContain('.agent-monitor, .agent-context { min-width: 0; min-height: 0; background: var(--surface-window); }');
  expect(settingsCss).toContain('background: var(--surface-window);');
});
