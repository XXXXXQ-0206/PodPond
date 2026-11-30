import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { app, ipcMain, net, type IpcMainInvokeEvent } from "electron";
import type { McpServerConfig, McpServerState, McpToolInfo, McpToolResult } from "../src/types/controlPlane";
import {
  assertReadOnlyMcpTool,
  filterReadOnlyMcpTools,
  type McpRuntimeBridge,
  parseJsonRpcResponse,
  type RawMcpTool,
  validateServerInput,
  validateServerList,
} from "./mcp-protocol";

const RPC_TIMEOUT_MS = 10_000;
const MAX_STDIO_BYTES = 2 * 1024 * 1024;
const PROTOCOL_VERSION = "2024-11-05";

type CachedServer = {
  state: McpServerState;
  rawTools: RawMcpTool[];
};

async function runStdioRpc(
  command: string,
  args: string[],
  requests: Array<{ id?: number; method: string; params?: object }>,
): Promise<Map<number, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
    const responses = new Map<number, unknown>();
    const expectedIds = requests.filter((req): req is { id: number; method: string; params?: object } => typeof req.id === "number").map(req => req.id);
    let buffer = "";
    let stderrText = "";
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (err) reject(err);
      else resolve(responses);
    };

    const timer = setTimeout(() => {
      finish(new Error("MCP stdio 服务响应超时。"));
    }, RPC_TIMEOUT_MS);

    child.on("error", err => finish(new Error(`启动 MCP 服务失败：${err.message}`)));
    child.stderr.on("data", chunk => {
      if (stderrText.length < 2048) stderrText += String(chunk);
    });
    child.stdout.on("data", chunk => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_STDIO_BYTES) {
        finish(new Error("MCP 输出超过体积限制。"));
        return;
      }
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed) as { id?: unknown; error?: { message?: unknown }; result?: unknown };
          if (typeof msg.id === "number") {
            if (msg.error) {
              const reason = typeof msg.error.message === "string" ? msg.error.message : "MCP 调用出错";
              finish(new Error(reason));
              return;
            }
            responses.set(msg.id, msg.result);
            if (expectedIds.every(id => responses.has(id))) {
              finish();
              return;
            }
          }
        } catch {
          // Ignore non-JSON preamble diagnostics on stdout if well-formed JSON-RPC follows.
        }
      }
    });
    child.on("close", code => {
      if (!settled) {
        finish(new Error(stderrText.trim() || `MCP 进程提前退出 (code=${code ?? "unknown"})。`));
      }
    });

    for (const req of requests) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...req }) + "\n");
    }
    child.stdin.end();
  });
}

async function runHttpRpc(
  url: string,
  method: string,
  params: object | undefined,
  sessionId?: string,
): Promise<{ result: unknown; sessionId?: string }> {
  const id = Math.floor(Math.random() * 100_000) + 10;
  const response = await net.fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`MCP HTTP 请求失败 (${response.status})。`);
  }
  const nextSession = response.headers.get("mcp-session-id") ?? sessionId;
  const bodyText = await response.text();
  return { result: parseJsonRpcResponse(bodyText, id), sessionId: nextSession };
}

async function probeServer(config: McpServerConfig): Promise<CachedServer> {
  if (!config.enabled) {
    return { state: { ...config, status: "disabled", tools: [] }, rawTools: [] };
  }
  try {
    let rawList: unknown;
    if (config.transport === "stdio") {
      const replies = await runStdioRpc(config.command!, config.args ?? [], [
        {
          id: 1,
          method: "initialize",
          params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "podpond", version: "1.0" } },
        },
        { method: "notifications/initialized", params: {} },
        { id: 2, method: "tools/list", params: {} },
      ]);
      rawList = (replies.get(2) as { tools?: unknown } | undefined)?.tools;
    } else {
      const init = await runHttpRpc(config.url!, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "podpond", version: "1.0" },
      });
      await net.fetch(config.url!, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(init.sessionId ? { "Mcp-Session-Id": init.sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
        signal: AbortSignal.timeout(3_000),
      }).catch(() => undefined);
      const listed = await runHttpRpc(config.url!, "tools/list", {}, init.sessionId);
      rawList = (listed.result as { tools?: unknown } | undefined)?.tools;
    }
    const rawTools = Array.isArray(rawList) ? (rawList as RawMcpTool[]) : [];
    const tools: McpToolInfo[] = filterReadOnlyMcpTools(config, rawTools);
    return { state: { ...config, status: "connected", tools }, rawTools };
  } catch (err) {
    return {
      state: { ...config, status: "error", error: err instanceof Error ? err.message : "连接失败", tools: [] },
      rawTools: [],
    };
  }
}

async function invokeTool(config: McpServerConfig, rawTool: RawMcpTool | undefined, toolName: string, args: Record<string, unknown>): Promise<McpToolResult> {
  assertReadOnlyMcpTool(toolName, rawTool);
  const started = Date.now();
  let result: { content?: unknown; isError?: boolean };
  if (config.transport === "stdio") {
    const replies = await runStdioRpc(config.command!, config.args ?? [], [
      {
        id: 1,
        method: "initialize",
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "podpond", version: "1.0" } },
      },
      { method: "notifications/initialized", params: {} },
      { id: 2, method: "tools/call", params: { name: toolName, arguments: args } },
    ]);
    result = (replies.get(2) as { content?: unknown; isError?: boolean } | undefined) ?? {};
  } else {
    const init = await runHttpRpc(config.url!, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "podpond", version: "1.0" },
    });
    const call = await runHttpRpc(config.url!, "tools/call", { name: toolName, arguments: args }, init.sessionId);
    result = (call.result as { content?: unknown; isError?: boolean } | undefined) ?? {};
  }
  return {
    serverId: config.id,
    toolName,
    content: result.content ?? result,
    isError: Boolean(result.isError),
    durationMs: Date.now() - started,
  };
}

export function registerMcpBridge(trusted: (event: IpcMainInvokeEvent) => boolean): McpRuntimeBridge {
  const dir = path.join(app.getPath("userData"), "mcp");
  const file = path.join(dir, "servers.json");
  let cache = new Map<string, CachedServer>();
  let saveQueue = Promise.resolve();
  const listeners = new Set<(tools: McpToolInfo[]) => void>();

  function collectConnectedTools(configs?: McpServerConfig[]): McpToolInfo[] {
    const tools: McpToolInfo[] = [];
    const allowedIds = configs ? new Set(configs.filter(item => item.enabled).map(item => item.id)) : null;
    for (const [id, entry] of cache.entries()) {
      if (allowedIds && !allowedIds.has(id)) continue;
      if (entry.state.status !== "connected") continue;
      tools.push(...filterReadOnlyMcpTools(entry.state, entry.rawTools));
    }
    return tools;
  }

  function notifyListeners(configs?: McpServerConfig[]): void {
    const tools = collectConnectedTools(configs);
    for (const listener of listeners) {
      try {
        listener(tools);
      } catch {
        // Listener errors must not break MCP state transitions.
      }
    }
  }

  async function loadConfigs(): Promise<McpServerConfig[]> {
    try {
      const parsed = JSON.parse(await fs.readFile(file, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return [];
      const valid: McpServerConfig[] = [];
      for (const item of parsed) {
        try {
          const checked = validateServerInput(item);
          if (checked.id) valid.push({ ...checked, id: checked.id });
        } catch {
          // Ignore corrupted record.
        }
      }
      return valid;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      return [];
    }
  }

  async function saveConfigs(configs: McpServerConfig[]): Promise<void> {
    const next = validateServerList(configs);
    const task = saveQueue.then(async () => {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file, JSON.stringify(next, null, 2), "utf8");
    });
    saveQueue = task.catch(() => undefined);
    await task;
  }

  async function refreshAll(configs?: McpServerConfig[]): Promise<McpServerState[]> {
    const list = configs ?? (await loadConfigs());
    const entries = await Promise.all(list.map(async cfg => [cfg.id, await probeServer(cfg)] as const));
    cache = new Map(entries);
    notifyListeners(list);
    return entries.map(([, entry]) => entry.state);
  }

  async function callReadOnlyTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpToolResult> {
    const list = await loadConfigs();
    const target = list.find(item => item.id === serverId && item.enabled);
    if (!target) throw new Error("找不到已启用的 MCP 服务器。");
    let cached = cache.get(target.id);
    if (!cached) {
      cached = await probeServer(target);
      cache.set(target.id, cached);
    }
    const rawTool = cached.rawTools.find(item => item.name === toolName);
    return invokeTool(target, rawTool, toolName, args);
  }

  function handle(channel: string, handler: (event: IpcMainInvokeEvent, input?: unknown) => Promise<unknown>) {
    ipcMain.handle("podpond:mcp:" + channel, (event, input) => {
      if (!trusted(event)) throw new Error("Untrusted renderer");
      return handler(event, input);
    });
  }

  handle("list-servers", async () => {
    const list = await loadConfigs();
    if (cache.size === 0 && list.length > 0) return refreshAll(list);
    return list.map(cfg => cache.get(cfg.id)?.state ?? { ...cfg, status: cfg.enabled ? "error" : "disabled", tools: [] });
  });

  handle("save-server", async (_event, input) => {
    const checked = validateServerInput(input);
    const list = await loadConfigs();
    const id = checked.id ?? "mcp-" + crypto.randomUUID().slice(0, 8);
    const updated: McpServerConfig = { ...checked, id };
    const next = list.some(item => item.id === id)
      ? list.map(item => (item.id === id ? updated : item))
      : [...list, updated];
    await saveConfigs(next);
    return refreshAll(next);
  });

  handle("remove-server", async (_event, input) => {
    if (typeof input !== "string" || !input.trim()) throw new Error("缺少服务器 ID。");
    const list = await loadConfigs();
    const next = list.filter(item => item.id !== input.trim());
    await saveConfigs(next);
    return refreshAll(next);
  });

  handle("refresh", () => refreshAll());

  handle("call-tool", async (_event, input) => {
    if (!input || typeof input !== "object") throw new Error("参数无效。");
    const { serverId, toolName, args } = input as { serverId?: unknown; toolName?: unknown; args?: unknown };
    if (typeof serverId !== "string" || typeof toolName !== "string") throw new Error("缺少 MCP 工具参数。");
    const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
    return callReadOnlyTool(serverId, toolName, safeArgs);
  });

  return {
    async listConnectedTools(): Promise<McpToolInfo[]> {
      const list = await loadConfigs();
      if (list.some(cfg => cfg.enabled && !cache.has(cfg.id))) {
        await refreshAll(list);
      }
      return collectConnectedTools(list);
    },
    callReadOnlyTool,
    subscribeTools(listener: (tools: McpToolInfo[]) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
