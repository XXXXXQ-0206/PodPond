// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RestApiClient } from '../../services/apiClient';
import { initialSnapshot } from '../../services/mockData';
import { ConsoleContext, type ConsoleContextValue } from '../../state/ConsoleContext';
import { createInitialState } from '../../state/consoleReducer';
import type { Thread } from '../../types/domain';
import { WorkerConversation } from '../agent/WorkerConversation';
import { RouterConversation } from '../agent/RouterConversation';
import {
  AgentActivityGroup,
  AgentTeamCollapseList,
  AgentThoughtBlock,
} from './AgentStream';
import { extractStepActivities } from './agentStreamModel';
import { AgentTrace } from './AgentTrace';

const sampleThread: Thread = {
  id: 'thread-unified-1',
  alertName: 'OrderApiHighMemory',
  namespace: 'demo-app',
  target: 'order-api',
  severity: 'warning',
  status: 'resolved',
  workerId: 'k8s-observer',
  routingMode: 'direct',
  createdAt: '2026-11-29T12:00:00.000Z',
  durationMs: 1450,
  totalTokens: 980,
  objective: '全面排查 order-api 的容器日志与就绪状态',
  metricsProfile: { memorySeries: [], cpuSeries: [], errorSeries: [], limitMi: 512, labels: [] },
  pendingApproval: null,
  postMortem: '',
  agentTeam: [
    {
      id: 'sub-log-1',
      role: 'diagnostician',
      label: '容器日志诊断员',
      status: 'completed',
      totalTokens: 420,
      summary: '在近期容器日志中捕获到 OOMKilled 退出信号。',
    },
    {
      id: 'sub-net-2',
      role: 'recovery_reviewer',
      label: '健康恢复核验员',
      status: 'running',
      summary: '正在核对上游连接池与服务端点。',
    },
  ],
  steps: [
    {
      id: 'step-1',
      role: 'k8s-observer',
      roleType: 'worker',
      timestamp: '2026-11-29T12:00:01.000Z',
      latencyMs: 650,
      tokens: 460,
      thinking: '先读取 order-api 的近期容器日志与 Pod 事件。',
      inlineSpill: { refId: 'spill-1', inlineTokens: 120, totalLines: 240, ratio: '82%' },
      executionTrace: [
        {
          kind: 'tool_call',
          tool: 'get_pod_logs',
          arguments: { target: 'order-api', observation: 'logs' },
        },
        {
          kind: 'observation',
          tool: 'get_pod_logs',
          output: { tail: 'Exit Code 137 (OOMKilled)' },
        },
        {
          kind: 'tool_call',
          tool: 'get_k8s_events',
          arguments: { target: 'order-api', observation: 'events' },
        },
        {
          kind: 'observation',
          tool: 'get_k8s_events',
          output: { count: 2 },
        },
        {
          kind: 'summary',
          text: '已确认 `order-api` 最近发生过 **OOMKilled** 重启。',
        },
      ],
    },
  ],
};

it('unifies EventsPage sidebars background to --surface-window', () => {
  const css = readFileSync(resolve(__dirname, '../../pages/events-page.css'), 'utf8');
  expect(css).toMatch(/\.events-list,\s*\.events-report\s*\{[^}]*background:\s*var\(--surface-window\)/);
  expect(css).not.toMatch(/\.events-list,\s*\.events-report\s*\{[^}]*background:\s*var\(--surface-shell\)/);
});

it('renders Codex-style collapsible thinking, grouped tool activities, and sub-agent team summaries', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const onOpenSpill = vi.fn();
  const onOpenTool = vi.fn();
  const onSelectMember = vi.fn();
  const activities = extractStepActivities(sampleThread.steps[0]);

  try {
    await act(async () =>
      root.render(
        createElement(
          'div',
          null,
          createElement(AgentThoughtBlock, {
            content: '检查容器内存压力并对比阈值',
            running: true,
          }),
          createElement(AgentActivityGroup, {
            summary: `执行了 ${activities.length} 项工具调用`,
            activities,
            onOpenSpill,
            onOpenTool,
          }),
          createElement(AgentTeamCollapseList, {
            members: sampleThread.agentTeam!,
            onSelectMember,
          }),
        ),
      ),
    );

    const thoughtBtn = host.querySelector<HTMLButtonElement>('.ag-thought__trigger')!;
    expect(thoughtBtn.getAttribute('data-running')).toBe('true');
    expect(host.querySelector('.ag-thought__body')?.textContent).toContain('检查容器内存压力');
    await act(async () => thoughtBtn.click());
    expect(host.querySelector('.ag-thought__body')).toBeNull();

    const groupBtn = host.querySelector<HTMLButtonElement>('.ag-activity-group > .ag-activity__trigger')!;
    expect(groupBtn.textContent).toContain('执行了 2 项工具调用');
    await act(async () => groupBtn.click());
    const rows = host.querySelectorAll('.ag-activity__row');
    expect(rows).toHaveLength(2);

    const firstRowBtn = rows[0].querySelector<HTMLButtonElement>('.ag-activity__trigger')!;
    await act(async () => firstRowBtn.click());
    const execCard = host.querySelector('.ag-exec-card')!;
    expect(execCard.textContent).toContain('Exit Code 137');

    const spillBtn = [...host.querySelectorAll<HTMLButtonElement>('.ag-activity__link')].find(btn =>
      btn.textContent?.includes('查看原始日志'),
    )!;
    await act(async () => spillBtn.click());
    expect(onOpenSpill).toHaveBeenCalledWith('spill-1');

    // sub-agent running item starts expanded, click jump action
    const jumpBtn = [...host.querySelectorAll<HTMLButtonElement>('.ag-team-member .ag-activity__link')].find(btn =>
      btn.textContent?.includes('在工作台打开此智能体'),
    )!;
    await act(async () => jumpBtn.click());
    expect(onSelectMember).toHaveBeenCalledWith('sub-net-2');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('renders identical .ag-stream structure in both AgentTrace and opened WorkerConversation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const workerNames = new Map([['k8s-observer', '集群观察者']]);
  const api = new RestApiClient('/api/v1');
  const context: ConsoleContextValue = {
    api,
    state: createInitialState(initialSnapshot),
    isMock: false,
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

  try {
    await act(async () =>
      root.render(
        createElement(AgentTrace, {
          thread: sampleThread,
          workerNames,
          onOpenSpill: vi.fn(),
          onOpenTool: vi.fn(),
        }),
      ),
    );
    expect(host.querySelector('.ag-stream')).toBeTruthy();
    expect(host.querySelector('.ag-prompt__bubble')?.textContent).toContain('全面排查 order-api');
    expect(host.querySelector('.ag-team-strip')).toBeTruthy();
    expect(host.querySelector('.ag-thought__trigger')).toBeTruthy();
    expect(host.querySelector('.ag-activity-group')).toBeTruthy();
    expect(host.querySelector('.ag-response')?.textContent).toContain('OOMKilled');

    await act(async () =>
      root.render(
        createElement(
          ConsoleContext.Provider,
          { value: context },
          createElement(WorkerConversation, {
            thread: sampleThread,
            assignments: [sampleThread],
            workerNames,
            selectedAgent: sampleThread.agentTeam![0],
            onSelect: vi.fn(),
            onOpenSpill: vi.fn(),
            onOpenIncident: vi.fn(),
            onOpenTool: vi.fn(),
            onLocate: vi.fn(),
          }),
        ),
      ),
    );
    expect(host.querySelector('.worker-conversation-flow > .ag-stream')).toBeTruthy();
    expect(host.querySelector('.ag-prompt__bubble')?.textContent).toContain('全面排查 order-api');
    expect(host.querySelector('.ag-thought__trigger')).toBeTruthy();
    expect(host.querySelector('.ag-activity-group')).toBeTruthy();
    expect(host.querySelector('.ag-response')?.textContent).toContain('捕获到 OOMKilled');

    const routerContext: ConsoleContextValue = {
      ...context,
      state: createInitialState({
        ...initialSnapshot,
        threads: [sampleThread],
        routerTimeline: [
          {
            id: 'turn-1',
            kind: 'message',
            role: 'user',
            timestamp: '2026-11-29T12:00:00.000Z',
            text: '全面排查 order-api',
            thinkingLevel: 'mid',
            model: 'deepseek-flash',
            threadIds: [sampleThread.id],
          },
        ],
      }),
    };
    await act(async () =>
      root.render(
        createElement(
          ConsoleContext.Provider,
          { value: routerContext },
          createElement(RouterConversation, {
            location: null,
            onScope: vi.fn(),
            onOpenWorker: vi.fn(),
            onOpenIncident: vi.fn(),
            onOpenSession: vi.fn(),
            workerNames,
          }),
        ),
      ),
    );
    expect(host.querySelector('.router-message.is-user .router-user-turn .router-copy')?.textContent).toContain('全面排查 order-api');
    expect(host.querySelector('.router-task-group .ag-thought__trigger')).toBeTruthy();
    expect(host.querySelector('.router-task-group .ag-activity-group')).toBeTruthy();
    expect(host.querySelector('.router-task-group .ag-team-strip')).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
