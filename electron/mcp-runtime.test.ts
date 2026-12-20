import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { ipcHandlers, mockFetch, getUserDataDir } = vi.hoisted(() => {
  let userDataDir = '';
  return {
    ipcHandlers: new Map<string, (event: unknown, input?: unknown) => Promise<unknown>>(),
    mockFetch: vi.fn(),
    getUserDataDir: () => userDataDir,
    setUserDataDir: (dir: string) => { userDataDir = dir; },
  };
});

let tempDir = '';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return tempDir || getUserDataDir();
      return os.tmpdir();
    },
  },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, input?: unknown) => Promise<unknown>) => {
      ipcHandlers.set(channel, handler);
    },
  },
  net: {
    fetch: (...args: unknown[]) => mockFetch(...args),
  },
}));

import { registerMcpBridge } from './mcp';

async function writeServersConfig(dir: string, servers: unknown[]) {
  const mcpDir = path.join(dir, 'mcp');
  await fs.mkdir(mcpDir, { recursive: true });
  await fs.writeFile(path.join(mcpDir, 'servers.json'), JSON.stringify(servers), 'utf8');
}

describe('MCP runtime bridge security and transport', () => {
  beforeEach(async () => {
    ipcHandlers.clear();
    mockFetch.mockReset();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'podpond-mcp-test-'));
  });

  afterEach(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      tempDir = '';
    }
  });

  it('rejects tools when server is in error state or tool is not in discovered read-only list, and trims raw tool names', async () => {
    await writeServersConfig(tempDir, [
      { id: 'mcp-err1', name: 'down', transport: 'http', url: 'http://127.0.0.1:9101/mcp', enabled: true },
      { id: 'mcp-ok01', name: 'prom', transport: 'http', url: 'http://127.0.0.1:9102/mcp', enabled: true },
    ]);

    const calls: Array<{ url: string; method?: string; options?: RequestInit }> = [];
    mockFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) as { id?: number; method?: string } : {};
      calls.push({ url, method: body.method, options });
      if (url.includes('9101')) {
        return new Response('down', { status: 503 });
      }
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' },
        });
      }
      if (body.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      if (body.method === 'tools/list') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            tools: [
              { name: ' query_range ', description: 'Read metrics', annotations: { readOnlyHint: true } },
              { name: ' hidden_write ', description: 'Dangerous', annotations: { destructiveHint: true } },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (body.method === 'tools/call') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [{ type: 'text', text: 'ok' }] },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('unexpected', { status: 400 });
    });

    const bridge = registerMcpBridge(() => true);
    const tools = await bridge.listConnectedTools();
    expect(tools.map(t => t.name)).toEqual(['query_range']);

    const callCountAfterProbe = calls.length;

    // Server in error state must reject without executing tools/call
    await expect(bridge.callReadOnlyTool('mcp-err1', 'any_tool', {})).rejects.toThrow();
    expect(calls.length).toBe(callCountAfterProbe);

    // Tool not in discovered list must reject without executing tools/call
    await expect(bridge.callReadOnlyTool('mcp-ok01', 'undiscovered_tool', {})).rejects.toThrow();
    await expect(bridge.callReadOnlyTool('mcp-ok01', 'hidden_write', {})).rejects.toThrow();
    expect(calls.length).toBe(callCountAfterProbe);

    // Trimmed discovered read-only tool succeeds and sends notifications/initialized + redirect/credentials flags
    const res = await bridge.callReadOnlyTool('mcp-ok01', 'query_range', { q: 'up' });
    expect(res.isError).toBe(false);
    expect(res.content).toEqual([{ type: 'text', text: 'ok' }]);

    const invokeCalls = calls.slice(callCountAfterProbe);
    expect(invokeCalls.map(c => c.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
    for (const c of calls) {
      expect(c.options?.redirect).toBe('error');
      expect(c.options?.credentials).toBe('omit');
    }
  });

  it('rejects oversized MCP HTTP responses before exhausting memory', async () => {
    await writeServersConfig(tempDir, [
      { id: 'mcp-big1', name: 'big', transport: 'http', url: 'http://127.0.0.1:9103/mcp', enabled: true },
    ]);
    mockFetch.mockImplementation(async (_url: string, options?: RequestInit) => {
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) as { id?: number; method?: string } : {};
      if (body.method === 'initialize') {
        const huge = 'x'.repeat(2 * 1024 * 1024 + 1024);
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { huge } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(null, { status: 202 });
    });

    registerMcpBridge(() => true);
    const listHandler = ipcHandlers.get('podpond:mcp:list-servers')!;
    const states = await listHandler({}) as Array<{ id: string; status: string; error?: string }>;
    expect(states[0].status).toBe('error');
    expect(states[0].error).toContain('体积限制');
  });

  it('handles stdio MCP servers that exit on stdin EOF or exit immediately without crashing on EPIPE', async () => {
    const delayedScript = path.join(tempDir, 'mcp-eof-sensitive.cjs');
    await fs.writeFile(
      delayedScript,
      `
const readline = require('node:readline');
process.stdin.on('end', () => {
  // Compliant MCP server exiting immediately upon stdin EOF before async replies finish
  process.exit(2);
});
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05' } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping_status', description: 'Ping', annotations: { readOnlyHint: true } }] } }) + '\\n');
    }, 40);
  } else if (msg.method === 'tools/call') {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'pong' }] } }) + '\\n');
    }, 40);
  }
});
`,
      'utf8',
    );

    const instantExitScript = path.join(tempDir, 'mcp-instant-exit.cjs');
    await fs.writeFile(instantExitScript, 'process.exit(1);\n', 'utf8');

    await writeServersConfig(tempDir, [
      { id: 'mcp-stdio1', name: 'eof-sensitive', transport: 'stdio', command: process.execPath, args: [delayedScript], enabled: true },
      { id: 'mcp-stdio2', name: 'instant-exit', transport: 'stdio', command: process.execPath, args: [instantExitScript], enabled: true },
    ]);

    const bridge = registerMcpBridge(() => true);
    const listHandler = ipcHandlers.get('podpond:mcp:list-servers')!;
    const states = await listHandler({}) as Array<{ id: string; status: string; tools: Array<{ name: string }> }>;

    const okServer = states.find(s => s.id === 'mcp-stdio1');
    const badServer = states.find(s => s.id === 'mcp-stdio2');
    expect(okServer?.status).toBe('connected');
    expect(okServer?.tools.map(t => t.name)).toEqual(['ping_status']);
    expect(badServer?.status).toBe('error');

    const callResult = await bridge.callReadOnlyTool('mcp-stdio1', 'ping_status', {});
    expect(callResult.content).toEqual([{ type: 'text', text: 'pong' }]);
  });

  it('serializes concurrent save-server calls without losing updates and guards against stale out-of-order refreshes', async () => {
    let releaseSlowProbe!: () => void;
    const slowProbeGate = new Promise<void>(resolve => {
      releaseSlowProbe = resolve;
    });
    let slowInitCount = 0;

    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string };
      if (body.method === 'notifications/initialized') {
        return new Response('', { status: 202 });
      }
      if (url === 'http://127.0.0.1:4101/mcp' && body.method === 'initialize') {
        slowInitCount += 1;
        if (slowInitCount === 1) {
          await slowProbeGate;
        }
      }
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05' } }), { status: 200 });
      }
      if (body.method === 'tools/list') {
        const toolName = url.includes('4101') ? 'query_one' : 'query_two';
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: [{ name: toolName, description: toolName, annotations: { readOnlyHint: true } }] },
        }), { status: 200 });
      }
      return new Response('', { status: 404 });
    });

    const bridge = registerMcpBridge(() => true);
    const seenToolSnapshots: string[][] = [];
    bridge.subscribeTools(tools => {
      seenToolSnapshots.push(tools.map(t => t.name).sort());
    });

    const saveHandler = ipcHandlers.get('podpond:mcp:save-server')!;
    const p1 = saveHandler({}, { id: 'mcp-srv1', name: 'srv1', transport: 'http', url: 'http://127.0.0.1:4101/mcp', enabled: true });
    const p2 = saveHandler({}, { id: 'mcp-srv2', name: 'srv2', transport: 'http', url: 'http://127.0.0.1:4102/mcp', enabled: true });

    // Second save finishes faster while first save's refreshAll is still gated on slowProbeGate.
    await p2;
    releaseSlowProbe();
    await p1;

    // Both servers must be persisted (no lost write) and the stale first refresh must not overwrite newer cache.
    const persisted = JSON.parse(await fs.readFile(path.join(tempDir, 'mcp', 'servers.json'), 'utf8')) as Array<{ id: string }>;
    expect(persisted.map(item => item.id).sort()).toEqual(['mcp-srv1', 'mcp-srv2']);
    const connectedTools = await bridge.listConnectedTools();
    expect(connectedTools.map(t => t.name).sort()).toEqual(['query_one', 'query_two']);
    expect(seenToolSnapshots.at(-1)).toEqual(['query_one', 'query_two']);
  });
});
