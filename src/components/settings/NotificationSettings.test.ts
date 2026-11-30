// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsoleContext, type ConsoleContextValue } from '../../state/ConsoleContext';
import { createInitialState } from '../../state/consoleReducer';
import { initialSnapshot } from '../../services/mockData';
import { NotificationSettings } from './NotificationSettings';

const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;

describe('NotificationSettings', () => {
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

  it('loads masked webhook config, saves new webhook URL, and tests delivery', async () => {
    const getNotificationWebhook = vi.fn(async () => ({
      configured: false, enabled: false, maskedUrl: '',
      events: ['pending_proposal', 'auto_approved', 'auto_rejected_fallback', 'execution_completed'] as const,
    }));
    const setNotificationWebhook = vi.fn(async (input) => ({
      configured: true, enabled: input.enabled, maskedUrl: 'https://open.feishu.cn/open-...6789',
      events: input.events,
    }));
    const testNotificationWebhook = vi.fn(async () => ({ ok: true, statusCode: 200, latencyMs: 18, detail: 'ok' }));

    const context = {
      state: createInitialState(structuredClone(initialSnapshot)),
      api: { getNotificationWebhook, setNotificationWebhook, testNotificationWebhook } as unknown as ConsoleContextValue['api'],
      isMock: false,
      connection: 'connected',
      controlPlane: undefined,
      setControlPlane: vi.fn(),
      page: 'settings',
      setPage: vi.fn(),
      selectThread: vi.fn(),
      runWatchdogDrill: vi.fn(),
      approve: vi.fn(),
      rejectAndReplan: vi.fn(),
    } as ConsoleContextValue;

    await act(async () => {
      root.render(createElement(ConsoleContext.Provider, { value: context }, createElement(NotificationSettings)));
    });

    const switchBtn = container.querySelector('button[role="switch"]') as HTMLButtonElement;
    await act(async () => { switchBtn.click(); });

    const input = container.querySelector('input[aria-label="Webhook 地址"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'https://open.feishu.cn/open-apis/bot/v2/hook/test6789');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const saveBtn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('保存通知配置')) as HTMLButtonElement;
    await act(async () => { saveBtn.click(); });

    expect(setNotificationWebhook).toHaveBeenCalledWith({
      enabled: true,
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test6789',
      events: ['pending_proposal', 'auto_approved', 'auto_rejected_fallback', 'execution_completed'],
      clearUrl: false,
    });
    expect(container.textContent).toContain('https://open.feishu.cn/open-...6789');

    const testBtn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('发送测试')) as HTMLButtonElement;
    await act(async () => { testBtn.click(); });
    expect(testNotificationWebhook).toHaveBeenCalled();
    expect(container.textContent).toContain('HTTP 200');
  });
});
