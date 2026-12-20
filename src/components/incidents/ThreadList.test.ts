// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsoleContextValue } from '../../state/ConsoleContext';
import { ConsoleContext } from '../../state/ConsoleContext';
import type { Thread } from '../../types/domain';
import { ThreadList } from './ThreadList';

function thread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    target: 'order-api',
    namespace: 'demo-app',
    alertName: 'HighCPU',
    severity: 'warning',
    status: 'running',
    workerId: 'worker-01',
    routingMode: 'Norma read-only',
    createdAt: '2026-11-25T12:00:00Z',
    durationMs: 4250,
    totalTokens: 1380,
    metricsProfile: { memorySeries: [], cpuSeries: [], errorSeries: [], limitMi: 0, labels: [] },
    pendingApproval: null,
    postMortem: null,
    steps: [],
    ...overrides,
  };
}

const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;
const onSelect = vi.fn();
const onSelectAgent = vi.fn();

async function renderTree(threads: Thread[], view: 'graph' | 'tree' = 'tree') {
  const context = {
    api: {}, state: { snapshot: { pods: [] } }, isMock: false,
  } as unknown as ConsoleContextValue;
  await act(async () => {
    root.render(createElement(ConsoleContext.Provider, { value: context },
      createElement(ThreadList, {
        view, threads, selectedId: '', onSelect, onSelectAgent,
        workerNames: new Map([['worker-01', '诊断 Worker 01'], ['worker-02', '诊断 Worker 02']]),
      })));
  });
}

function treeButton(key: string) {
  const row = container.querySelector<HTMLElement>('[data-tree-key="' + key + '"]');
  if (!row) throw new Error('Missing tree row ' + key);
  return row;
}

describe('Router worker tree', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    document.body.append(container);
    root = createRoot(container);
    onSelect.mockReset();
    onSelectAgent.mockReset();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders connected nested agents without exposing their session IDs', async () => {
    const rootThread = thread('T-11111111111111111111111111111111');
    const child = thread('T-22222222222222222222222222222222', {
      parentThreadId: rootThread.id,
      workerId: 'worker-02',
      status: 'pending_approval',
      totalTokens: 2400,
      diagnostic: { objective: 'Read service readiness', target: 'redis-store', observation: 'readiness' },
      target: 'redis-store',
    });
    const grandchild = thread('T-33333333333333333333333333333333', {
      parentThreadId: child.id,
      workerId: 'worker-02', status: 'resolved', totalTokens: 520, durationMs: 1100,
    });
    await renderTree([rootThread, child, grandchild]);

    expect(treeButton('router').closest('.wt-treeitem')?.getAttribute('aria-expanded')).toBe('true');
    expect(treeButton(rootThread.id).closest('.wt-treeitem')?.getAttribute('aria-level')).toBe('2');
    expect(treeButton(child.id).closest('.wt-treeitem')?.getAttribute('aria-level')).toBe('3');
    expect(treeButton(child.id).textContent).toContain('检查服务就绪状态');
    expect(treeButton(child.id).getAttribute('aria-label')).toContain('诊断 Worker 02 · 待审批');
    expect(treeButton(child.id).textContent).toContain('2.4k tokens');
    expect(treeButton(rootThread.id).textContent).toContain('4.3 秒');
    expect(container.textContent).not.toContain(rootThread.id);
  });

  it('expands and navigates the tree with arrow keys and Enter', async () => {
    const rootThread = thread('T-11111111111111111111111111111111');
    const child = thread('T-22222222222222222222222222222222', {
      parentThreadId: rootThread.id, status: 'resolved',
    });
    await renderTree([rootThread, child]);

    await act(async () => {
      const disclosure = container.querySelector<HTMLButtonElement>(
        '[data-tree-key="' + rootThread.id + '"]',
      )?.closest('.wt-treeitem')?.querySelector<HTMLButtonElement>('.wt-toggle');
      if (!disclosure) throw new Error('Missing tree disclosure button');
      disclosure.click();
    });
    expect(container.querySelector('[data-tree-key="' + rootThread.id + '"]')?.closest('.wt-treeitem')
      ?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-tree-key="' + child.id + '"]')).toBeNull();

    await act(async () => treeButton('router').focus());
    await act(async () => treeButton('router').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    ));
    expect(document.activeElement).toBe(treeButton(rootThread.id));
    await act(async () => treeButton(rootThread.id).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    ));
    expect(treeButton(rootThread.id).closest('.wt-treeitem')?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => treeButton(rootThread.id).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    ));
    expect(document.activeElement).toBe(treeButton(child.id));
    await act(async () => treeButton(child.id).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    ));
    expect(onSelect).toHaveBeenCalledWith(child.id);
  });

  it('preserves parentRole levels in the alternate keyboard tree view', async () => {
    const rootThread = thread('T-11111111111111111111111111111111', {
      agentTeam: [
        { id: 'private-lead-session-id', role: 'lead', label: 'Norma Worker', status: 'completed' },
        { id: 'private-child-session-id', role: 'diagnostician', parentRole: 'lead', label: '现象诊断', status: 'running' },
      ],
    });
    await renderTree([rootThread]);

    expect(treeButton(`${rootThread.id}|private-lead-session-id`).getAttribute('aria-level')).toBe('3');
    expect(treeButton(`${rootThread.id}|private-child-session-id`).getAttribute('aria-level')).toBe('4');
    await act(async () => treeButton(`${rootThread.id}|private-child-session-id`).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    ));
    expect(onSelectAgent).toHaveBeenCalledWith(rootThread.id, 'private-child-session-id');
  });

  it('shows real Norma teammates under their transaction and routes selection to that reply', async () => {
    const rootThread = thread('T-11111111111111111111111111111111', {
      agentTeam: [
        { id: 'private-child-session-id', role: 'diagnostician', label: '现象诊断', status: 'completed',
          startedAt: '2026-11-25T12:00:00Z', finishedAt: '2026-11-25T12:00:02Z', totalTokens: 1730,
          summary: '已确认 Redis 端点当前无就绪实例。' },
        { id: 'reviewer-session-id', role: 'recovery_reviewer', label: '恢复方案复核', status: 'running',
          startedAt: '2026-11-25T12:00:01Z', totalTokens: 640 },
      ],
    });
    await renderTree([rootThread]);

    const teamNodes = container.querySelectorAll('[data-agent-id]');
    expect(teamNodes).toHaveLength(2);
    const diagnostician = [...teamNodes].find(node => node.getAttribute('aria-label')?.startsWith('现象诊断'));
    expect(diagnostician).toBeDefined();
    expect(diagnostician?.getAttribute('aria-level')).toBe('3');
    expect(diagnostician?.textContent).toContain('1.7k tokens');
    expect(diagnostician?.textContent).toContain('2.0 秒');
    expect(container.textContent).not.toContain('private-child-session-id');
    await act(async () => diagnostician?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onSelectAgent).toHaveBeenCalledWith(rootThread.id, 'private-child-session-id');
  });

  it('renders linked sessions in the graph and selects the real subagent conversation', async () => {
    const rootThread = thread('T-11111111111111111111111111111111', {
      agentTeam: [
        { id: 'private-lead-session-id', role: 'lead', label: 'Norma Worker', status: 'running' },
        { id: 'private-child-session-id', role: 'diagnostician', parentRole: 'lead', label: '现象诊断', status: 'running',
          summary: '已确认 Redis 就绪状态异常。' },
        { id: 'private-reviewer-session-id', role: 'recovery_reviewer', parentRole: 'lead', label: '恢复方案复核', status: 'completed' },
      ],
    });
    const child = thread('T-22222222222222222222222222222222', {
      parentThreadId: rootThread.id, target: 'redis-store', status: 'pending_approval',
    });
    await renderTree([rootThread, child], 'graph');

    expect(container.querySelector('[aria-label="子智能体关系图"]')).not.toBeNull();
    expect(container.querySelectorAll('.wg-edge:not(.wg-edge-trunk)')).toHaveLength(5);
    expect(container.querySelectorAll('.wg-edge-trunk')).toHaveLength(2);
    expect(container.querySelector('.wg-edge')?.getAttribute('pathLength')).toBe('1');
    expect(container.textContent).toContain('Router');
    expect(container.textContent).toContain('redis-store');
    expect(container.textContent).toContain('现象诊断');
    expect(container.textContent).toContain('恢复方案复核');
    const lead = container.querySelector('[aria-label^="事务协调"]');
    const diagnosis = container.querySelector('[aria-label^="现象诊断"]');
    expect(lead).not.toBeNull();
    expect(Number(diagnosis?.parentElement?.style.top.replace('px', '')))
      .toBeGreaterThan(Number(lead?.parentElement?.style.top.replace('px', '')));
    expect(container.textContent).not.toContain(rootThread.id);
    expect(container.textContent).not.toContain('private-child-session-id');
    expect(container.textContent).not.toContain('Norma Worker');

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label^="现象诊断"]')?.click());
    expect(onSelectAgent).toHaveBeenCalledWith(rootThread.id, 'private-child-session-id');
  });

  it('keeps collapsed transaction descendants hidden in the graph', async () => {
    const rootThread = thread('T-11111111111111111111111111111111', {
      agentTeam: [
        { id: 'private-lead-session-id', role: 'lead', label: 'Norma Worker', status: 'completed' },
        { id: 'private-child-session-id', role: 'diagnostician', parentRole: 'lead', label: '现象诊断', status: 'completed' },
      ],
    });
    const child = thread('T-22222222222222222222222222222222', { parentThreadId: rootThread.id, alertName: 'OOMKilled' });
    const grandchild = thread('T-33333333333333333333333333333333', { parentThreadId: child.id, alertName: 'ConnRefused' });
    await renderTree([rootThread, child, grandchild], 'graph');
    expect(container.querySelectorAll('.wg-node-wrap.thread')).toHaveLength(3);

    await act(async () => container.querySelector<HTMLButtonElement>('.wg-node-wrap.thread .wg-disclosure')?.click());
    expect(container.querySelectorAll('.wg-node-wrap.thread')).toHaveLength(1);
    expect(container.textContent).not.toContain('现象诊断');
  });

  it('zooms the graph and opens a dismissible expanded canvas', async () => {
    await renderTree([thread('T-11111111111111111111111111111111')], 'graph');
    const readZoom = () => container.querySelector('.wg-controls span')?.textContent;
    const before = readZoom();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="放大关系图"]')?.click());
    expect(readZoom()).not.toBe(before);

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="展开关系图"]')?.click());
    expect(container.querySelector('.worktree-graph.is-expanded')).not.toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(container.querySelector('.worktree-graph.is-expanded')).toBeNull();
  });

  it('toggles between the graph tree and the classic Worktree list view', async () => {
    await renderTree([thread('T-11111111111111111111111111111111')], 'graph');
    expect(container.querySelector('.worktree-graph')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="切换至 Worktree 列表"]')?.click());
    expect(container.querySelector('.worktree-graph')).toBeNull();
    expect(container.querySelector('.wt-tree')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="切换至子智能体树状图"]')?.click());
    expect(container.querySelector('.worktree-graph')).not.toBeNull();
  });

  it('catches cancelThread rejection with user feedback and syncs CreateChild target when inventory loads asynchronously', async () => {
    let resolveTools!: (val: { tools: []; targets: string[] }) => void;
    const cancelThread = vi.fn().mockRejectedValue(new Error('仅可取消尚在排队中的诊断事务。'));
    const listTools = vi.fn(() => new Promise<{ tools: []; targets: string[] }>(res => { resolveTools = res; }));
    const queued = thread('T-queued-1', { status: 'queued', target: 'order-api' });

    const context = {
      api: { cancelThread, listTools, createDiagnosticTask: vi.fn() },
      state: { snapshot: { pods: [] } },
      isMock: false,
    } as unknown as ConsoleContextValue;

    await act(async () => {
      root.render(createElement(ConsoleContext.Provider, { value: context },
        createElement(ThreadList, {
          view: 'tree', threads: [queued], selectedId: queued.id, onSelect, onSelectAgent,
          workerNames: new Map([['worker-01', '诊断 Worker 01']]),
        })));
    });

    // Click cancel button -> error must be caught and shown in an alert role
    const cancelBtn = container.querySelector<HTMLButtonElement>('.wt-cancel-queued')!;
    expect(cancelBtn).toBeTruthy();
    await act(async () => {
      cancelBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(cancelThread).toHaveBeenCalledWith(queued.id);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('仅可取消尚在排队中的诊断事务');

    // Open CreateChild while pods is empty; then resolve inventory asynchronously
    const addChildBtn = container.querySelector<HTMLButtonElement>('[aria-label="创建只读子任务"]')!;
    await act(async () => addChildBtn.click());
    const targetSelect = container.querySelector<HTMLSelectElement>('[aria-label="子任务工作负载"]')!;
    expect(targetSelect.value).toBe('');

    await act(async () => {
      resolveTools({ tools: [], targets: ['redis-store', 'order-api'] });
      await Promise.resolve();
    });
    expect(targetSelect.value).toBe('order-api');
  });
});
