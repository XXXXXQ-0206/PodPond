// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialSnapshot } from '../services/mockData';
import { RestApiClient } from '../services/apiClient';
import { ConsoleContext, type ConsoleContextValue } from '../state/ConsoleContext';
import { createInitialState } from '../state/consoleReducer';
import type { SessionHistory, Thread } from '../types/domain';
import { EventsPage } from './EventsPage';

const firstId = 'T-0123456789abcdef0123456789abcdef';
const childId = 'T-fedcba9876543210fedcba9876543210';
const contextThread = {
  ...initialSnapshot.threads[0], id: firstId, parentThreadId: undefined,
  alertName: 'DemoOrderApiHighTraffic', postMortem: null, pendingApproval: null, steps: [],
};

describe('session history', () => {
  const container = document.createElement('div');
  let root: ReturnType<typeof createRoot>;
  const writeText = vi.fn<(text: string) => Promise<void>>();
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    writeText.mockResolvedValue(undefined);
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
    vi.unstubAllGlobals();
    writeText.mockReset();
  });

  async function show(threads: Thread[], history?: SessionHistory) {
    const context: ConsoleContextValue = {
      api: new RestApiClient('/api/v1'),
      state: createInitialState({ ...initialSnapshot, threads, routerTimeline: [] }),
      isMock: false,
      connection: 'connected',
      controlPlane: undefined,
      setControlPlane: vi.fn(),
      page: 'events',
      setPage: vi.fn(),
      selectThread: vi.fn(),
      runWatchdogDrill: vi.fn(),
      approve: vi.fn(),
      rejectAndReplan: vi.fn(),
    };
    await act(async () => root.render(createElement(ConsoleContext.Provider, { value: context },
      createElement(EventsPage, { history, onOpenApproval: vi.fn() }))));
  }

  function press(target: Element, key: string) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }

  it('copies the full identifier from More while keeping it out of rendered history', async () => {
    await show([contextThread]);
    const more = container.querySelector<HTMLButtonElement>('.events-entry [aria-label="更多"]')!;
    expect(container.textContent).toContain('请求量异常升高');
    expect(container.textContent).not.toContain(firstId);
    expect(document.querySelector('[role=menu]')).toBeNull();

    await act(async () => press(more, 'ArrowDown'));
    const option = document.querySelector<HTMLButtonElement>('[role=menuitem]')!;
    expect(option.textContent).toBe('复制会话 ID');
    expect(document.activeElement).toBe(option);
    await act(async () => press(option, 'Escape'));
    expect(document.querySelector('[role=menu]')).toBeNull();
    expect(document.activeElement).toBe(more);

    await act(async () => more.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[role=menuitem]')!.click());
    expect(writeText).toHaveBeenCalledWith(firstId);
    expect(container.querySelector('.events-copy-feedback')?.textContent).toBe('已复制会话 ID');
    expect(container.textContent).not.toContain(firstId);
  });

  it('opens the requested archived child and keeps identifiers out of Router message text', async () => {
    const child = { ...contextThread, id: childId, parentThreadId: firstId, alertName: '核对服务就绪状态' };
    await show([contextThread], {
      thread: child, relatedThreads: [],
      routerTimeline: [{ id: 'message-1', kind: 'message', role: 'router', text: '已调度 ' + childId, timestamp: child.createdAt }],
    });
    expect(container.querySelector('.incident-heading h2')?.textContent).toBe('核对服务就绪状态');
    expect(container.querySelector('.events-history-conversation')?.textContent).toContain('已调度 该会话');
    expect(container.textContent).not.toContain(childId);
    const more = container.querySelector<HTMLButtonElement>('.events-history-heading [aria-label="更多"]')!;
    await act(async () => more.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[role=menuitem]')!.click());
    expect(writeText).toHaveBeenCalledWith(childId);
  });

  it('renders formatted Router history and a safe Markdown postmortem', async () => {
    const report = {
      ...contextThread,
      status: 'resolved' as const,
      postMortem: [
        '# 复查结果', '', '| 项目 | 结果 |', '| --- | --- |', '| 就绪 | **1/1** |', '',
        '[会话详情](javascript:alert(1))',
      ].join('\n'),
    };
    await show([report], {
      thread: report, relatedThreads: [],
      routerTimeline: [{ id: 'message-2', kind: 'message', role: 'router',
        text: '已完成 **两项检查**。\n\n- 日志无异常', timestamp: report.createdAt }],
    });

    expect(container.querySelector('.events-markdown-content h1')?.textContent).toBe('复查结果');
    expect(container.querySelector('.events-markdown-content table td strong')?.textContent).toBe('1/1');
    expect(container.querySelector('.events-markdown-content a')).toBeNull();
    expect(container.querySelector('.events-history-markdown strong')?.textContent).toBe('两项检查');
    expect(container.querySelectorAll('.events-history-markdown li')).toHaveLength(1);
  });

  it('keeps unsuccessful diagnoses out of the completed filter', async () => {
    await show([
      { ...contextThread, status: 'resolved', outcome: 'diagnosis_failed' },
      { ...contextThread, id: childId, status: 'resolved', outcome: 'health_verified' },
    ]);
    const rows = () => [...container.querySelectorAll('.events-entry')].map(row => row.textContent);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toContain('诊断失败');
    expect(rows()[1]).toContain('健康复查通过');

    const status = container.querySelector<HTMLSelectElement>('select.events-filter')!;
    await act(async () => {
      status.value = 'resolved';
      status.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain('健康复查通过');
  });
});
