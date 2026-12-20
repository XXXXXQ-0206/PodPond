// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RestApiClient } from '../services/apiClient';
import { initialSnapshot } from '../services/mockData';
import { ConsoleContext, type ConsoleContextValue } from '../state/ConsoleContext';
import { createInitialState } from '../state/consoleReducer';
import { WorkloadsPage } from './WorkloadsPage';

describe('WorkloadsPage incident scope persistence', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    sessionStorage.clear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('clears persisted selectedDeployment when opened with initialScope.threadId', async () => {
    sessionStorage.setItem('podpond.workloadsUi.v1', JSON.stringify({
      selectedDeployment: 'redis-store',
      tab: 'pods',
      metricThreadId: '',
    }));

    const snapshot = structuredClone(initialSnapshot);
    const orderThread = snapshot.threads.find(t => t.target === 'order-api')!;
    const context: ConsoleContextValue = {
      api: new RestApiClient('/api/v1'),
      state: createInitialState(snapshot),
      isMock: true,
      connection: 'connected',
      controlPlane: undefined,
      setControlPlane: vi.fn(),
      page: 'workloads',
      setPage: vi.fn(),
      selectThread: vi.fn(),
      runWatchdogDrill: vi.fn(),
      approve: vi.fn(),
      rejectAndReplan: vi.fn(),
    };

    await act(async () => {
      root.render(
        createElement(
          ConsoleContext.Provider,
          { value: context },
          createElement(WorkloadsPage, {
            onOpenPodLogs: vi.fn(),
            initialScope: { threadId: orderThread.id },
            initialTab: 'pods',
          }),
        ),
      );
    });

    // Must show order-api pods, NOT empty due to intersecting with stale redis-store
    expect(container.textContent).not.toContain('当前范围没有运行实例');
    expect(container.textContent).toContain('order-api');
    // Only ONE row in deployment list should be marked .active (the incident row, not both incident and redis-store)
    const activeRows = container.querySelectorAll('.deployment-row.active');
    expect(activeRows).toHaveLength(1);
    expect(activeRows[0].textContent).toContain('order-api');
  });
});
