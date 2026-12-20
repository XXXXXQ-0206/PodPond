import { describe, expect, it } from 'vitest';
import {
  assertReadOnlyMcpTool,
  filterReadOnlyMcpTools,
  normalizeMcpTools,
  parseJsonRpcResponse,
  sanitizeMcpToolAlias,
  validateServerInput,
} from './mcp-protocol';

describe('MCP protocol guardrails', () => {
  it('validates stdio and loopback/https http server configurations safely', () => {
    expect(validateServerInput({
      name: 'k8s-readonly',
      transport: 'stdio',
      command: 'python',
      args: ['-m', 'mcp_k8s'],
      enabled: true,
    })).toMatchObject({ name: 'k8s-readonly', transport: 'stdio', command: 'python', args: ['-m', 'mcp_k8s'] });

    expect(validateServerInput({
      name: 'local-prom',
      transport: 'http',
      url: 'http://127.0.0.1:9100/mcp',
    })).toMatchObject({ name: 'local-prom', transport: 'http', url: 'http://127.0.0.1:9100/mcp' });

    expect(() => validateServerInput({ name: 'bad', transport: 'stdio', command: 'sh -c "rm -rf" | cat' })).toThrow();
    expect(() => validateServerInput({ name: 'remote-http', transport: 'http', url: 'http://10.0.0.5:9100/mcp' })).toThrow();
    expect(() => validateServerInput({ name: 'creds', transport: 'http', url: 'https://user:pass@mcp.local' })).toThrow();
  });

  it('enforces read-only tool invocation guardrails', () => {
    expect(() => assertReadOnlyMcpTool('list_pods', { annotations: { readOnlyHint: true } })).not.toThrow();
    expect(() => assertReadOnlyMcpTool('query_range')).not.toThrow();
    expect(() => assertReadOnlyMcpTool('getOffset')).not.toThrow();
    expect(() => assertReadOnlyMcpTool('readOutput')).not.toThrow();
    expect(() => assertReadOnlyMcpTool('k8s.getPodMetrics')).not.toThrow();
    expect(() => assertReadOnlyMcpTool('prom:queryRange')).not.toThrow();
    expect(() => assertReadOnlyMcpTool('delete_pod')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('deletePod')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('execCommand')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('executeCommand')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('run_cmd')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('runCmd')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('writeFile')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('ScaleDeployment')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('runCommand')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('k8s.runCommand')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('k8s.delete')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('pod/exec')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('fs:apply')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('HTTPPost')).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('custom_action', { annotations: { destructiveHint: true } })).toThrow('只读查询类工具');
    expect(() => assertReadOnlyMcpTool('custom_action', { annotations: { readOnlyHint: false } })).toThrow('只读查询类工具');
  });

  it('normalizes discovered tools and parses JSON/SSE RPC responses', () => {
    const tools = normalizeMcpTools({ id: 'mcp-1', name: 'prom' }, [
      { name: 'query_range', description: 'Run PromQL', inputSchema: { type: 'object' } },
      { name: '' },
    ]);
    expect(tools).toEqual([
      { serverId: 'mcp-1', serverName: 'prom', name: 'query_range', description: 'Run PromQL', inputSchema: { type: 'object' } },
    ]);

    expect(parseJsonRpcResponse('{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}', 2)).toEqual({ tools: [] });
    expect(parseJsonRpcResponse('event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n', 2)).toEqual({ ok: true });
    expect(parseJsonRpcResponse(
      'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\nevent: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}\n\n',
      2,
    )).toEqual({ ok: true });
    expect(() => parseJsonRpcResponse(
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message","params":{"text":"only log"}}\n\n',
      2,
    )).toThrow('有效响应');
    expect(() => parseJsonRpcResponse('{"jsonrpc":"2.0","method":"notifications/message"}', 2)).toThrow('有效响应');
    expect(() => parseJsonRpcResponse('{"jsonrpc":"2.0","id":2,"error":{"message":"boom"}}', 2)).toThrow('boom');
  });

  it('filters out non-readonly tools before syncing to relay or model', () => {
    const filtered = filterReadOnlyMcpTools({ id: 'mcp-1', name: 'k8s-helper' }, [
      { name: 'get_pod_metrics', description: 'Read metrics', annotations: { readOnlyHint: true } },
      { name: 'delete_pod', description: 'Delete pod', annotations: { destructiveHint: true } },
      { name: 'custom_exec', description: 'Run', annotations: { readOnlyHint: false } },
    ]);
    expect(filtered.map(t => t.name)).toEqual(['get_pod_metrics']);
    expect(sanitizeMcpToolAlias(0, 'get.pod/metrics:v1')).toBe('mcp_0_get_pod_metrics_v1');
  });
});
