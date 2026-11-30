// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelApi } from '../../types/model';
import { ModelProfiles } from './ModelProfiles';

const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;

describe('ModelProfiles', () => {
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

  it('renders per-key balances, pool statuses, batch add form, and refresh balances trigger', async () => {
    const refreshBalances = vi.fn(async () => ({ updated: 2 }));
    const addKeys = vi.fn(async () => ({ added: 2, skippedDuplicates: 0 }));
    const api: ModelApi = {
      list: vi.fn<ModelApi['list']>(async () => ({
        activeId: 'p-ds',
        profiles: [
          {
            id: 'p-ds',
            name: 'DeepSeek',
            baseUrl: 'https://api.deepseek.com',
            model: 'deepseek-flash',
            hasKey: true,
            failoverEnabled: true,
            activeKeyId: 'k2',
            keys: [
              {
                id: 'k1',
                label: 'Key 1',
                maskedKey: 'sk-11••••1111',
                enabled: true,
                status: 'exhausted',
                lastError: '余额不足，已标记用尽',
                balance: {
                  supported: true,
                  available: false,
                  currency: 'CNY',
                  totalBalance: '0.00',
                  checkedAt: '2026-11-27T06:00:00Z',
                },
              },
              {
                id: 'k2',
                label: 'Key 2',
                maskedKey: 'sk-22••••2222',
                enabled: true,
                status: 'ready',
                balance: {
                  supported: true,
                  available: true,
                  currency: 'CNY',
                  totalBalance: '68.50',
                  checkedAt: '2026-11-27T06:00:00Z',
                },
              },
            ],
          },
          {
            id: 'p-qwen',
            name: 'Qwen 备用',
            baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            model: 'qwen-plus',
            hasKey: true,
            failoverEnabled: true,
            activeKeyId: 'k3',
            keys: [
              {
                id: 'k3',
                label: 'Key 1',
                maskedKey: 'sk-33••••3333',
                enabled: true,
                status: 'ready',
              },
            ],
          },
        ],
      })),
      save: vi.fn(async () => undefined),
      activate: vi.fn(async () => undefined),
      move: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      test: vi.fn(async () => ({ model: 'deepseek-flash', latencyMs: 120 })),
      analyze: vi.fn(async () => ({ model: 'deepseek-flash', text: 'ok', latencyMs: 90 })),
      addKeys,
      activateKey: vi.fn(async () => undefined),
      setKeyEnabled: vi.fn(async () => undefined),
      removeKey: vi.fn(async () => undefined),
      setFailover: vi.fn(async () => undefined),
      refreshBalances,
    };

    await act(async () => {
      root.render(createElement(ModelProfiles, { api }));
    });

    expect(container.textContent).toContain('号池 1/2 可用');
    expect(container.textContent).toContain('sk-11••••1111');
    expect(container.textContent).toContain('¥0.00 · 已用尽');
    expect(container.textContent).toContain('余额 ¥68.50');
    expect(container.textContent).toContain('备用顺位 #2');
    expect(container.textContent).toContain('余额未查询');

    const refreshAllBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes('刷新全部余额'))!;
    await act(async () => {
      refreshAllBtn.click();
    });
    expect(refreshBalances).toHaveBeenCalledTimes(1);

    const addKeyBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent?.trim() === '添加 Key')!;
    await act(async () => {
      addKeyBtn.click();
    });
    const textarea = container.querySelector('form.settings-pool-add textarea[name="keysText"]') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    textarea.value = 'sk-test-alpha\nsk-test-beta';
    const submitBtn = container.querySelector('form.settings-pool-add button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    expect(addKeys).toHaveBeenCalledWith({
      profileId: 'p-ds',
      keysText: 'sk-test-alpha\nsk-test-beta',
      labelPrefix: 'Key',
    });
  });
});
