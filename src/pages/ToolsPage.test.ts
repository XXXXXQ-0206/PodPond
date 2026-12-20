// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolsPage } from './ToolsPage';
import { ConsoleContext, type ConsoleContextValue } from '../state/ConsoleContext';
import type { ToolCapability, ToolInventory } from '../types/tools';

function entry(overrides: Partial<ToolCapability> = {}): ToolCapability {
  return {
    id: 'inspect_deployment_rollout',
    label: '发布与版本历史',
    description: '查看发布状态。',
    source: 'kubernetes',
    risk: 'read',
    state: 'available',
    observation: 'rollout',
    ...overrides,
  };
}

const run = vi.fn();
const inventory = vi.fn<() => Promise<ToolInventory>>();
const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;

function click(label: string) {
  const button = [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  if (!button) throw new Error('Button missing: ' + label);
  button.click();
}

async function renderPage(tools: ToolCapability[]) {
  inventory.mockResolvedValue({ tools, targets: ['order-api', 'redis-store'] });
  const context = {
    api: { listTools: inventory, runTool: run },
    state: { snapshot: { threads: [] } },
    isMock: false,
    connection: 'connected',
  } as unknown as ConsoleContextValue;
  await act(async () => {
    root.render(createElement(ConsoleContext.Provider, { value: context }, createElement(ToolsPage, {})));
  });
}

describe('operator tool catalog', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    inventory.mockReset();
    run.mockReset();
  });

  it('runs a live tool before any incident has called it and displays its evidence', async () => {
    run.mockResolvedValue({
      toolId: 'inspect_deployment_rollout', target: 'order-api', summary: '发布检查完成',
      observedAt: '2026-11-25T16:00:00Z', durationMs: 12,
      result: { deployment: { name: 'order-api', readyReplicas: 1 } },
    });
    await renderPage([entry()]);
    expect(container.querySelector('.tool-grid > .tool-card h3 code')?.textContent).toBe('inspect_deployment_rollout');
    await act(async () => click('查看详情'));
    expect(container.querySelector('#tool-detail-title code')?.textContent).toBe('inspect_deployment_rollout');
    await act(async () => click('运行只读检查'));
    expect(run).toHaveBeenCalledWith('inspect_deployment_rollout', 'order-api');
    expect(container.querySelector('.tool-evidence')?.textContent).toContain('发布检查完成');
    expect(container.querySelector('.tool-facts')?.textContent).toContain('已就绪1');
  });

  it('explains disabled capabilities and only offers the runner for available read tools', async () => {
    await renderPage([entry({ state: 'unavailable', reason: '集群尚未连接。' })]);
    expect(container.querySelector('.tool-card footer .tool-state')?.textContent).toBe('不可用');
    await act(async () => click('查看详情'));
    expect(container.querySelector('[role=dialog]')?.textContent).toContain('集群尚未连接。');
    expect(container.querySelector('.tool-runner')).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('filters the original card grid by risk', async () => {
    await renderPage([entry(), entry({
      id: 'k8s_rollout_deployment', label: '回滚发布版本', risk: 'approval', observation: undefined,
    })]);
    expect(container.querySelectorAll('.tool-grid > .tool-card')).toHaveLength(2);
    await act(async () => click('人工审批'));
    expect(container.querySelectorAll('.tool-grid > .tool-card')).toHaveLength(1);
    expect(container.querySelector('.tool-grid h3')?.textContent).toBe('k8s_rollout_deployment');
    expect(container.querySelector('.tool-list-heading span')?.textContent).toBe('1');
  });

  it('invokes relay-synced read-only MCP tools when local electron IPC is unavailable', async () => {
    const callRelayMcp = vi.fn().mockResolvedValue({
      serverId: 'mcp-1234', serverName: 'prom-mcp', toolName: 'query_promql',
      content: { value: 42 }, isError: false, durationMs: 9,
    });
    inventory.mockResolvedValue({
      tools: [entry()],
      targets: ['order-api'],
      mcpTools: [{ serverId: 'mcp-1234', serverName: 'prom-mcp', name: 'query_promql', description: 'Read PromQL' }],
    });
    const context = {
      api: { listTools: inventory, runTool: run, callRelayMcp },
      state: { snapshot: { threads: [] } },
      isMock: false,
      connection: 'connected',
    } as unknown as ConsoleContextValue;
    await act(async () => {
      root.render(createElement(ConsoleContext.Provider, { value: context }, createElement(ToolsPage, {})));
    });
    expect(container.textContent).toContain('外部 MCP 工具（只读）');
    expect(container.textContent).toContain('query_promql');
    await act(async () => click('调用检查'));
    expect(callRelayMcp).toHaveBeenCalledWith({
      serverId: 'mcp-1234', toolName: 'query_promql', arguments: {},
    });
    expect(container.textContent).toContain('42');

    const argsInput = container.querySelector<HTMLInputElement>('input[aria-label="query_promql JSON 参数"]')!;
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(argsInput, '[1, 2, 3]');
      argsInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    callRelayMcp.mockClear();
    await act(async () => click('调用检查'));
    expect(callRelayMcp).not.toHaveBeenCalled();
    expect(container.querySelector('.mcp-tools-section [role="alert"]')?.textContent).toContain('JSON 参数必须为对象');
  });

  it('renders workspace read/write and sandbox tools with guarded risk filtering', async () => {
    await renderPage([
      entry({ id: 'read_file', label: '读取文件', source: 'workspace', risk: 'read', observation: undefined }),
      entry({ id: 'write_file', label: '写入文件', source: 'workspace', risk: 'guarded', observation: undefined }),
      entry({ id: 'run_sandbox_command', label: '执行沙箱命令', source: 'terminal', risk: 'approval', observation: undefined }),
    ]);
    expect(container.querySelectorAll('.tool-grid > .tool-card')).toHaveLength(3);
    await act(async () => click('按策略校验'));
    expect(container.querySelectorAll('.tool-grid > .tool-card')).toHaveLength(1);
    expect(container.querySelector('.tool-grid > .tool-card h3 code')?.textContent).toBe('write_file');
    await act(async () => click('查看详情'));
    expect(container.querySelector('#tool-detail-title code')?.textContent).toBe('write_file');
    expect(container.querySelector('[role=dialog]')?.textContent).toContain('受控工作区');
  });
});
