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

  it('allows clearing env-default webhook and preserves unsaved toggles across identical snapshot refreshes', async () => {
    const initialWebhook = {
      configured: true,
      enabled: true,
      maskedUrl: 'https://hooks.example.com/env...1234',
      events: ['pending_proposal', 'execution_completed'] as ('pending_proposal' | 'execution_completed')[],
      usingEnvDefault: true,
    };
    const getNotificationWebhook = vi.fn(async () => ({ ...initialWebhook, events: [...initialWebhook.events] }));
    const setNotificationWebhook = vi.fn(async (input) => ({
      configured: !input.clearUrl,
      enabled: Boolean(input.enabled && !input.clearUrl),
      maskedUrl: input.clearUrl ? '' : initialWebhook.maskedUrl,
      events: input.events,
      usingEnvDefault: false,
    }));

    const stableApi = { getNotificationWebhook, setNotificationWebhook } as unknown as ConsoleContextValue['api'];
    const buildContext = () => {
      const snap = structuredClone(initialSnapshot);
      snap.notificationSettings = { ...initialWebhook, events: [...initialWebhook.events] };
      return {
        state: createInitialState(snap),
        api: stableApi,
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
    };

    await act(async () => {
      root.render(createElement(ConsoleContext.Provider, { value: buildContext() }, createElement(NotificationSettings)));
    });

    const switchBtn = container.querySelector('button[role="switch"]') as HTMLButtonElement;
    expect(switchBtn.getAttribute('aria-checked')).toBe('true');
    // User toggles switch off locally before saving
    await act(async () => { switchBtn.click(); });
    expect(switchBtn.getAttribute('aria-checked')).toBe('false');

    // Re-render with a fresh snapshot object carrying identical notificationSettings values
    await act(async () => {
      root.render(createElement(ConsoleContext.Provider, { value: buildContext() }, createElement(NotificationSettings)));
    });
    expect((container.querySelector('button[role="switch"]') as HTMLButtonElement).getAttribute('aria-checked')).toBe('false');

    // Clear button must be visible even when usingEnvDefault=true and pass clearUrl=true
    const clearBtn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('清除')) as HTMLButtonElement | undefined;
    expect(clearBtn).toBeDefined();
    await act(async () => { clearBtn!.click(); });
    expect(setNotificationWebhook).toHaveBeenCalledWith(expect.objectContaining({ clearUrl: true, enabled: false }));
  });
});
