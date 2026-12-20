// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RestApiClient } from '../../services/apiClient';
import { initialSnapshot } from '../../services/mockData';
import { ConsoleContext, type ConsoleContextValue } from '../../state/ConsoleContext';
import { createInitialState } from '../../state/consoleReducer';
import {
  DEFAULT_OPTIMIZER_FEW_SHOT,
  DEFAULT_OPTIMIZER_PROMPT,
  OPTIMIZER_TEMPLATE,
  buildOptimizerRequest,
  cleanOptimizedPromptOutput,
  composeOptimizerTemplate,
  readOptimizerSettings,
} from '../brand/promptOptimizer';
import { mergeModelCatalog } from '../brand/modelPreference';
import { PromptOptimizerSettings } from './PromptOptimizerSettings';

it('reassembles default template losslessly and builds clean optimizer requests', () => {
  expect(composeOptimizerTemplate()).toBe(OPTIMIZER_TEMPLATE);
  expect(cleanOptimizedPromptOutput('```text\nOutput:\n检查 order-api 状态\n```')).toBe('检查 order-api 状态');

  const merged = mergeModelCatalog([
    { id: 'deepseek-chat', label: 'deepseek-chat' },
    { id: 'deepseek-reasoner', label: 'deepseek-reasoner' },
  ]);
  expect(merged.map(item => item.id)).toEqual(['deepseek-flash', 'deepseek-pro']);
});

it('edits, validates, adds few-shots, discards, and persists Prompt Optimizer settings', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const api = new RestApiClient('/api/v1');
  const context: ConsoleContextValue = {
    api,
    state: createInitialState(initialSnapshot),
    isMock: false,
    connection: 'connected',
    availability: {
      cluster: 'ready',
      modelRelay: 'online',
      activeModel: 'deepseek-flash',
      models: [
        { id: 'deepseek-flash', label: 'deepseek-flash' },
        { id: 'deepseek-pro', label: 'deepseek-pro' },
      ],
    },
    controlPlane: undefined,
    setControlPlane: vi.fn(),
    page: 'settings',
    setPage: vi.fn(),
    selectThread: vi.fn(),
    runWatchdogDrill: vi.fn(),
    approve: vi.fn(),
    rejectAndReplan: vi.fn(),
  };

  try {
    await act(async () => root.render(createElement(ConsoleContext.Provider, { value: context },
      createElement(PromptOptimizerSettings))));

    expect(host.textContent).toContain('提示词优化 · 嘴替');
    expect(host.querySelector('.dsh-pfm-settings-badge')?.getAttribute('data-custom')).toBe('false');
    expect(host.querySelector('.dsh-pfm-settings-pending')).toBeNull();

    // Switch to custom fixed model deepseek-pro
    const customChoice = host.querySelector<HTMLInputElement>('input[type="radio"][name="dsh-pfm-model-route"]:not(:checked)')!;
    await act(async () => customChoice.click());
    expect(host.querySelector('.dsh-pfm-settings-pending')).toBeTruthy();

    const modelSelect = host.querySelector<HTMLSelectElement>('select[aria-label="指定优化模型"]')!;
    const setSelect = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    await act(async () => {
      setSelect.call(modelSelect, 'deepseek-pro');
      modelSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Add a custom few-shot item and fill it
    const addBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '添加示例')!;
    await act(async () => addBtn.click());
    const shotCard = host.querySelector<HTMLElement>('.dsh-pfm-settings-fewshot')!;
    expect(shotCard).toBeTruthy();
    const textareas = shotCard.querySelectorAll<HTMLTextAreaElement>('textarea');
    const setTa = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setTa.call(textareas[0], 'order-api 挂了');
      textareas[0].dispatchEvent(new Event('input', { bubbles: true }));
      setTa.call(textareas[1], '全面检查 order-api 的就绪状态、事件与日志');
      textareas[1].dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Save settings and verify persistence
    const saveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '保存')!;
    await act(async () => saveBtn.click());
    expect(host.querySelector('.dsh-pfm-settings-pending')).toBeNull();

    const stored = readOptimizerSettings();
    expect(stored.route).toBe('deepseek-pro');
    expect(stored.fewShots).toHaveLength(1);
    expect(stored.optimizerPrompt).toBe('');
    expect(stored.optimizerFewShot).toBe('');
    expect(composeOptimizerTemplate(stored.optimizerPrompt, stored.optimizerFewShot)).toBe(DEFAULT_OPTIMIZER_PROMPT + DEFAULT_OPTIMIZER_FEW_SHOT);

    const payload = buildOptimizerRequest('查 redis', stored, 'deepseek-flash');
    expect(payload.model).toBe('deepseek-pro');
    expect(payload.systemPrompt).toContain('Custom Example 1');
    expect(payload.systemPrompt).toContain('order-api 挂了');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('prevents $&-pattern corruption, caps composed systemPrompt at 48000 chars, and surfaces storage write errors', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();

  // 1. $& / $$ / $' in custom few-shots must remain literal and not duplicate </example>
  const specialPayload = buildOptimizerRequest('check nginx', {
    route: null,
    reasoningEffort: 'off',
    maxOutputTokens: 2048,
    timeoutMs: 30_000,
    optimizerPrompt: '',
    optimizerFewShot: '',
    fewShots: [{
      id: 'shot-dollar',
      type: 'rewrite',
      enabled: true,
      input: 'echo $$ && sed "s/foo/$&/"',
      output: '保留 $& 与 $$ 与 $\' 原文，不要误替换',
    }],
  }, 'deepseek-flash');
  expect(specialPayload.systemPrompt).toContain('保留 $& 与 $$ 与 $\' 原文');
  expect(specialPayload.systemPrompt.match(/<\/example>/g)).toHaveLength(1);

  // 2. Composed systemPrompt must be strictly bounded to <= 48000 characters
  const hugeSettings = {
    route: null,
    reasoningEffort: 'off' as const,
    maxOutputTokens: 2048,
    timeoutMs: 30_000,
    optimizerPrompt: 'P'.repeat(24_000),
    optimizerFewShot: '<example>\n' + 'F'.repeat(23_900) + '\n</example>',
    fewShots: Array.from({ length: 8 }, (_, idx) => ({
      id: `huge-${idx}`,
      type: 'rewrite' as const,
      enabled: true,
      input: 'I'.repeat(8000),
      output: 'O'.repeat(16_000),
    })),
  };
  const hugePayload = buildOptimizerRequest('diagnose', hugeSettings, 'deepseek-flash');
  expect(hugePayload.systemPrompt.length).toBeLessThanOrEqual(48_000);

  // 3. Storage failure must NOT falsely show "已保存"
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const api = new RestApiClient('/api/v1');
  const context: ConsoleContextValue = {
    api,
    state: createInitialState(initialSnapshot),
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
  };

  try {
    await act(async () => root.render(createElement(ConsoleContext.Provider, { value: context },
      createElement(PromptOptimizerSettings))));

    const customChoice = host.querySelector<HTMLInputElement>('input[type="radio"][name="dsh-pfm-model-route"]:not(:checked)')!;
    await act(async () => customChoice.click());

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    const saveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '保存')!;
    await act(async () => saveBtn.click());

    const statusEl = host.querySelector<HTMLElement>('.dsh-pfm-settings-status')!;
    expect(statusEl.getAttribute('data-error')).toBe('true');
    expect(statusEl.textContent).not.toContain('已保存');
    expect(host.querySelector('.dsh-pfm-settings-pending')).toBeTruthy();
    setItemSpy.mockRestore();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
