// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SuperAIOpsApi } from '../../services/apiClient';
import { initialSnapshot } from '../../services/mockData';
import { ConsoleContext, type ConsoleContextValue } from '../../state/ConsoleContext';
import { createInitialState } from '../../state/consoleReducer';
import { PodLogDialog } from './PodLogDialog';

describe('PodLogDialog', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function renderDialog(getPodLogs: SuperAIOpsApi['getPodLogs']) {
    const snapshot = structuredClone(initialSnapshot);
    const pod = snapshot.pods[1];
    const api = { getPodLogs } as unknown as SuperAIOpsApi;
    const value: ConsoleContextValue = {
      api,
      state: createInitialState(snapshot),
      isMock: false,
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
    return act(async () => {
      root.render(
        createElement(
          ConsoleContext.Provider,
          { value },
          createElement(PodLogDialog, { pod, onClose: vi.fn() }),
        ),
      );
      await Promise.resolve();
    });
  }

  it('displays previous container empty state when backend returns previousUnavailable: true', async () => {
    const getPodLogs = vi.fn<SuperAIOpsApi['getPodLogs']>()
      .mockResolvedValueOnce({ lines: [{ number: 1, timestamp: '12:00:00', level: 'INFO', text: 'ready' }] })
      .mockResolvedValueOnce({ lines: [], previous: true, previousUnavailable: true });

    await renderDialog(getPodLogs);
    const prevBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('上次崩溃容器'))!;
    await act(async () => {
      prevBtn.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('该 Pod 暂无已终止的前一实例容器日志。');
  });

  it('defers URL.revokeObjectURL after triggering download export', async () => {
    const createUrl = vi.fn(() => 'blob:mock-log');
    const revokeUrl = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }));
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const getPodLogs = vi.fn<SuperAIOpsApi['getPodLogs']>().mockResolvedValue({
      lines: [{ number: 1, timestamp: '12:00:00', level: 'ERROR', text: 'oom error' }],
    });

    await renderDialog(getPodLogs);
    const exportBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('导出 .log'))!;
    await act(async () => {
      exportBtn.click();
    });

    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrl).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(revokeUrl).toHaveBeenCalledWith('blob:mock-log');
  });
});
