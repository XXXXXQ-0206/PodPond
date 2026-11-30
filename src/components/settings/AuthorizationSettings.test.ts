// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsoleContext, type ConsoleContextValue } from '../../state/ConsoleContext';
import { createInitialState } from '../../state/consoleReducer';
import { initialSnapshot } from '../../services/mockData';
import { AuthorizationSettings } from './AuthorizationSettings';

const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;

describe('AuthorizationSettings', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('allows switching between manual, timeout_auto with countdown, and full_auto', async () => {
    const setAuthorizationPolicy = vi.fn(async (policy) => policy);
    const baseState = createInitialState(structuredClone(initialSnapshot));
    const context = {
      state: baseState,
      api: {} as ConsoleContextValue['api'],
      isMock: false,
      connection: 'connected',
      availability: { cluster: 'ready', modelRelay: 'offline' },
      controlPlane: undefined,
      setControlPlane: vi.fn(),
      page: 'settings',
      setPage: vi.fn(),
      selectThread: vi.fn(),
      runWatchdogDrill: vi.fn(),
      approve: vi.fn(),
      rejectAndReplan: vi.fn(),
      setAuthorizationPolicy,
    } as ConsoleContextValue;

    await act(async () => {
      root.render(
        createElement(ConsoleContext.Provider, { value: context }, createElement(AuthorizationSettings)),
      );
    });

    const timeoutCard = [...container.querySelectorAll('button[role="radio"]')].find((el) =>
      el.textContent?.includes('无人应答自动审批'),
    ) as HTMLButtonElement | undefined;
    expect(timeoutCard).toBeDefined();

    await act(async () => {
      timeoutCard?.click();
    });

    // Offline warning should appear when relay is offline and automated mode is selected.
    expect(container.textContent).toContain('模型中继当前离线');

    const preset30 = [...container.querySelectorAll('button')].find((el) => el.textContent === '30s') as
      | HTMLButtonElement
      | undefined;
    await act(async () => {
      preset30?.click();
    });

    const saveBtn = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('保存权限策略'),
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });

    expect(setAuthorizationPolicy).toHaveBeenCalledWith({ mode: 'timeout_auto', timeoutSeconds: 30 });
  });
});
