// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RestApiClient } from '../../services/apiClient';
import { initialSnapshot } from '../../services/mockData';
import { ConsoleContext, type ConsoleContextValue } from '../../state/ConsoleContext';
import { createInitialState } from '../../state/consoleReducer';
import type { ControlPlaneStatus } from '../../types/controlPlane';
import { ModelDiagnosis } from './ModelDiagnosis';

describe('ModelDiagnosis cache scoping', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    delete window.modelApi;
    vi.unstubAllGlobals();
  });

  it('isolates diagnosis results across different control planes / accounts even for the same thread id', async () => {
    const analyze = vi.fn().mockResolvedValue({
      text: 'Tenant-A secret diagnosis result',
      model: 'deepseek-pro',
      latencyMs: 120,
      tokens: 200,
    });
    window.modelApi = { analyze } as unknown as typeof window.modelApi;

    const thread = structuredClone(initialSnapshot.threads[0]);

    function renderWithControlPlane(api: RestApiClient, controlPlane: ControlPlaneStatus) {
      const ctx: ConsoleContextValue = {
        api,
        state: createInitialState(initialSnapshot),
        isMock: false,
        connection: 'connected',
        controlPlane,
        setControlPlane: vi.fn(),
        page: 'events',
        setPage: vi.fn(),
        selectThread: vi.fn(),
        runWatchdogDrill: vi.fn(),
        approve: vi.fn(),
        rejectAndReplan: vi.fn(),
      };
      return act(async () => {
        root.render(
          createElement(
            ConsoleContext.Provider,
            { value: ctx },
            createElement(ModelDiagnosis, { thread }),
          ),
        );
      });
    }

    const apiA = new RestApiClient('https://cluster-a.example/api/v1');
    const cpA: ControlPlaneStatus = {
      config: { apiUrl: 'https://cluster-a.example/api/v1', issuer: 'https://idp-a', clientId: 'cid' },
      session: { subject: 'user-a', roles: ['operator'] },
      loopbackDevelopment: false,
    };

    await renderWithControlPlane(apiA, cpA);
    // Open disclosure and run analysis
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.disclosure-trigger')!.click();
    });
    await act(async () => {
      const runBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent === '开始分析')!;
      runBtn.click();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Tenant-A secret diagnosis result');

    // Switch to control plane B / user-b with the same thread.id (e.g. T-104)
    const apiB = new RestApiClient('https://cluster-b.example/api/v1');
    const cpB: ControlPlaneStatus = {
      config: { apiUrl: 'https://cluster-b.example/api/v1', issuer: 'https://idp-b', clientId: 'cid' },
      session: { subject: 'user-b', roles: ['operator'] },
      loopbackDevelopment: false,
    };
    await renderWithControlPlane(apiB, cpB);

    expect(container.textContent).not.toContain('Tenant-A secret diagnosis result');
  });
});
