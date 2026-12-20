// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RestApiClient } from '../services/apiClient';
import { initialSnapshot } from '../services/mockData';
import { ConsoleContext, type ConsoleContextValue } from '../state/ConsoleContext';
import { createInitialState } from '../state/consoleReducer';
import { AgentPage } from './AgentPage';

describe('AgentPage reorganized workspace layout', () => {
  const container = document.createElement('div');
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    sessionStorage.clear();
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function renderAgentPage() {
    const api = new RestApiClient('/api/v1');
    const context: ConsoleContextValue = {
      api,
      state: createInitialState(initialSnapshot),
      isMock: true,
      connection: 'connected',
      controlPlane: undefined,
      setControlPlane: vi.fn(),
      page: 'agent',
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
          createElement(AgentPage, {
            location: null,
            onOpenIncident: vi.fn(),
            onOpenSession: vi.fn(),
            onOpenCluster: vi.fn(),
            onOpenPodLogs: vi.fn(),
            onOpenTool: vi.fn(),
          }),
        ),
      );
    });
  }

  it('unifies system monitor and K3s inspector into one left panel and dedicates the right rail to the agent tree with a view switcher', async () => {
    await renderAgentPage();

    const leftRail = container.querySelector('.agent-monitor')!;
    const rightRail = container.querySelector('.agent-context')!;
    // Left rail is a single unified panel (only one .pane-heading) with one continuous scroll body
    expect(leftRail.querySelectorAll('.pane-heading')).toHaveLength(1);
    expect(leftRail.querySelector('.system-monitor-body')).toBeTruthy();
    expect(leftRail.querySelector('.system-k3s')).toBeTruthy();
    expect(leftRail.textContent).toContain('系统与集群');
    expect(leftRail.textContent).toContain('K3s 资源');
    expect(leftRail.querySelector('.wt-tree')).toBeNull();

    // Verify embedded K3s tabs work inline in the unified left panel
    const eventsTab = leftRail.querySelector<HTMLButtonElement>('#inspect-tab-events')!;
    expect(eventsTab).toBeTruthy();
    await act(async () => eventsTab.click());
    expect(eventsTab.getAttribute('aria-selected')).toBe('true');

    // Right rail is dedicated to the agent tree in graph mode initially
    expect(rightRail.querySelector('.agent-inspector')).toBeNull();
    expect(rightRail.querySelector('.system-k3s')).toBeNull();
    expect(rightRail.querySelector('.worktree-graph')).toBeTruthy();
    expect(rightRail.querySelector('.wt-tree')).toBeNull();

    // Toggle right rail to Worktree list view and back to tree graph
    const toListBtn = rightRail.querySelector<HTMLButtonElement>('[aria-label="切换至 Worktree 列表"]')!;
    expect(toListBtn).toBeTruthy();
    await act(async () => toListBtn.click());
    expect(rightRail.querySelector('.wt-tree')).toBeTruthy();
    expect(rightRail.querySelector('.worktree-graph')).toBeNull();
    expect(sessionStorage.getItem('podpond.agentTreeView.v1')).toBe('tree');

    const toGraphBtn = rightRail.querySelector<HTMLButtonElement>('[aria-label="切换至子智能体树状图"]')!;
    expect(toGraphBtn).toBeTruthy();
    await act(async () => toGraphBtn.click());
    expect(rightRail.querySelector('.worktree-graph')).toBeTruthy();
    expect(sessionStorage.getItem('podpond.agentTreeView.v1')).toBe('graph');
  });

  it('supports resizing left and right columns with mouse drag, keyboard arrows, and double-click reset', async () => {
    await renderAgentPage();

    const workspace = container.querySelector<HTMLElement>('.agent-workspace')!;
    Object.defineProperty(workspace, 'clientWidth', { configurable: true, value: 1440 });
    expect(workspace.style.getPropertyValue('--agent-left-w')).toBe('280px');
    expect(workspace.style.getPropertyValue('--agent-right-w')).toBe('372px');

    const leftResizer = container.querySelector<HTMLElement>('[aria-label="调整左侧栏宽度"]')!;
    await act(async () => {
      leftResizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 280, bubbles: true, cancelable: true }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 330, bubbles: true }));
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    });
    expect(workspace.style.getPropertyValue('--agent-left-w')).toBe('330px');

    const rightResizer = container.querySelector<HTMLElement>('[aria-label="调整右侧栏宽度"]')!;
    await act(async () => {
      rightResizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    });
    // ArrowLeft expands right panel by 16px
    expect(workspace.style.getPropertyValue('--agent-right-w')).toBe('388px');
    expect(JSON.parse(localStorage.getItem('podpond.agentColumnWidths.v1')!)).toEqual({ left: 330, right: 388 });

    // Double click resets width to default
    await act(async () => {
      leftResizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(workspace.style.getPropertyValue('--agent-left-w')).toBe('280px');
  });

  it('locks WorktreeGraph to centered vertical scrolling without horizontal pan', () => {
    const css = readFileSync(resolve(__dirname, '../components/incidents/worktree-graph.css'), 'utf8');
    expect(css).toMatch(/\.wg-canvas\s*\{[^}]*overflow-x:\s*hidden;[^}]*overflow-y:\s*auto;/);
    expect(css).toMatch(/\.wg-stage\s*\{[^}]*margin:\s*0 auto;/);
  });

  it('cleans up window resize listeners on unmount mid-drag and resets persistent tabs when control plane changes', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const api1 = new RestApiClient('/api/v1');
    const cp1 = {
      config: { apiUrl: 'https://cp1.example/api/v1', issuer: 'https://idp1', clientId: 'c1' },
      session: { subject: 'alice', roles: ['operator'] },
      loopbackDevelopment: false,
    };
    const makeCtx = (api: RestApiClient, controlPlane: ConsoleContextValue['controlPlane']): ConsoleContextValue => ({
      api,
      state: createInitialState(initialSnapshot),
      isMock: false,
      connection: 'connected',
      controlPlane,
      setControlPlane: vi.fn(),
      page: 'agent',
      setPage: vi.fn(),
      selectThread: vi.fn(),
      runWatchdogDrill: vi.fn(),
      approve: vi.fn(),
      rejectAndReplan: vi.fn(),
    });

    await act(async () => {
      root.render(
        createElement(
          ConsoleContext.Provider,
          { value: makeCtx(api1, cp1) },
          createElement(AgentPage, {
            location: null,
            onOpenIncident: vi.fn(),
            onOpenSession: vi.fn(),
            onOpenCluster: vi.fn(),
            onOpenPodLogs: vi.fn(),
            onOpenTool: vi.fn(),
          }),
        ),
      );
    });

    // Open a worker tab via right rail click
    const workerNode = container.querySelector<HTMLButtonElement>('.wg-node-wrap.thread button');
    if (workerNode) {
      await act(async () => workerNode.click());
    }
    expect(container.querySelectorAll('.agent-worker-tab').length).toBeGreaterThan(0);
    expect(JSON.parse(sessionStorage.getItem('podpond.agentTabs.v1') || '[]').length).toBeGreaterThan(0);

    // Switch control plane / user session -> tabs & sessionStorage must reset
    const api2 = new RestApiClient('/api/v2');
    const cp2 = { ...cp1, session: null };
    await act(async () => {
      root.render(
        createElement(
          ConsoleContext.Provider,
          { value: makeCtx(api2, cp2) },
          createElement(AgentPage, {
            location: null,
            onOpenIncident: vi.fn(),
            onOpenSession: vi.fn(),
            onOpenCluster: vi.fn(),
            onOpenPodLogs: vi.fn(),
            onOpenTool: vi.fn(),
          }),
        ),
      );
    });
    expect(container.querySelectorAll('.agent-worker-tab')).toHaveLength(0);
    expect(JSON.parse(sessionStorage.getItem('podpond.agentTabs.v1') || '[]')).toHaveLength(0);

    // Start drag resize and unmount mid-drag -> window pointermove/pointerup/pointercancel listeners must be removed
    const leftResizer = container.querySelector<HTMLElement>('[aria-label="调整左侧栏宽度"]')!;
    addSpy.mockClear();
    removeSpy.mockClear();
    await act(async () => {
      leftResizer.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 280, bubbles: true, cancelable: true }));
    });
    const addedMove = addSpy.mock.calls.filter(([type]) => type === 'pointermove').length;
    expect(addedMove).toBeGreaterThanOrEqual(1);

    await act(async () => root.unmount());
    const removedMove = removeSpy.mock.calls.filter(([type]) => type === 'pointermove').length;
    const removedUp = removeSpy.mock.calls.filter(([type]) => type === 'pointerup').length;
    const removedCancel = removeSpy.mock.calls.filter(([type]) => type === 'pointercancel').length;
    expect(removedMove).toBeGreaterThanOrEqual(1);
    expect(removedUp).toBeGreaterThanOrEqual(1);
    expect(removedCancel).toBeGreaterThanOrEqual(1);

    root = createRoot(container);
  });
});
