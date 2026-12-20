import { isLoopback } from './control-plane-protocol';
import type { McpServerConfig, McpToolInfo, McpToolResult } from '../src/types/controlPlane';

export interface McpRuntimeBridge {
  listConnectedTools(): Promise<McpToolInfo[]>;
  callReadOnlyTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<McpToolResult>;
  subscribeTools(listener: (tools: McpToolInfo[]) => void): () => void;
}

const BLOCKED_MUTATION_RE = /^(?:delete|remove|drop|destroy|exec|execute|shell|apply|patch|scale|restart|kill|terminate|write|create|update|set|put|post|modify|mutate|rollback)$/i;
const MAX_SERVERS = 16;

function tokenizeMcpToolName(toolName: string): string[] {
  const tokens: string[] = [];
  for (const segment of toolName.split(/[_.:/-]+/)) {
    if (!segment) continue;
    const splitCamel = segment
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
    for (const part of splitCamel.split(/\s+/)) {
      if (part) tokens.push(part.toLowerCase());
    }
  }
  return tokens;
}

export function isBlockedMutationName(toolName: string): boolean {
  const tokens = tokenizeMcpToolName(toolName);
  for (let i = 0; i < tokens.length; i++) {
    if (BLOCKED_MUTATION_RE.test(tokens[i])) return true;
    if (tokens[i] === 'run' && (tokens[i + 1] === 'command' || tokens[i + 1] === 'cmd')) return true;
  }
  return false;
}

export interface RawMcpTool {
  name?: unknown;
  description?: unknown;
  inputSchema?: unknown;
  annotations?: {
    readOnlyHint?: unknown;
    destructiveHint?: unknown;
  };
}

export function validateServerInput(raw: unknown): Omit<McpServerConfig, 'id'> & { id?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('MCP 服务器配置无效。');
  const input = raw as Record<string, unknown>;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 64) throw new Error('请填写 1 至 64 字的 MCP 服务器名称。');
  const transport = input.transport === 'stdio' || input.transport === 'http' ? input.transport : null;
  if (!transport) throw new Error('仅支持 stdio 或 http 传输协议。');
  const enabled = input.enabled !== false;
  const id = typeof input.id === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(input.id.trim()) ? input.id.trim() : undefined;

  if (transport === 'stdio') {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!command || command.length > 260 || /[\0\r\n|&;<>]/.test(command)) {
      throw new Error('stdio 命令无效或包含不允许的字符。');
    }
    const argsRaw = Array.isArray(input.args) ? input.args : [];
    if (argsRaw.length > 32) throw new Error('stdio 参数过多（最多 32 项）。');
    const args = argsRaw.map(item => {
      if (typeof item !== 'string' || item.length > 512 || /[\0\r\n]/.test(item)) {
        throw new Error('stdio 参数格式无效。');
      }
      return item;
    });
    return { ...(id ? { id } : {}), name, transport, command, args, enabled };
  }

  const urlText = typeof input.url === 'string' ? input.url.trim() : '';
  let parsed: URL;
  try {
    parsed = new URL(urlText);
  } catch {
    throw new Error('MCP HTTP URL 格式无效。');
  }
  if (parsed.username || parsed.password || parsed.hash) throw new Error('MCP URL 不得包含凭据或片段。');
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback(parsed.toString()))) {
    throw new Error('仅允许 HTTPS 或本机回环地址的 HTTP MCP 服务。');
  }
  return { ...(id ? { id } : {}), name, transport, url: parsed.toString(), enabled };
}

export function validateServerList(servers: McpServerConfig[]): McpServerConfig[] {
  if (servers.length > MAX_SERVERS) throw new Error(`最多配置 ${MAX_SERVERS} 个 MCP 服务器。`);
  return servers;
}

export function normalizeMcpTools(server: Pick<McpServerConfig, 'id' | 'name'>, tools: unknown): McpToolInfo[] {
  if (!Array.isArray(tools)) return [];
  const result: McpToolInfo[] = [];
  for (const item of tools) {
    if (!item || typeof item !== 'object') continue;
    const tool = item as RawMcpTool;
    const name = typeof tool.name === 'string' ? tool.name.trim() : '';
    if (!name || name.length > 128) continue;
    const description = typeof tool.description === 'string' ? tool.description.slice(0, 600) : '';
    const inputSchema = tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
      ? tool.inputSchema as Record<string, unknown>
      : undefined;
    result.push({
      serverId: server.id,
      serverName: server.name,
      name,
      description,
      ...(inputSchema ? { inputSchema } : {}),
    });
  }
  return result;
}

export function assertReadOnlyMcpTool(toolName: string, rawTool?: RawMcpTool): void {
  if (!/^[a-zA-Z0-9_.:/-]{1,128}$/.test(toolName)) {
    throw new Error('MCP 工具名称无效。');
  }
  const annotations = rawTool?.annotations;
  if (annotations?.destructiveHint === true || annotations?.readOnlyHint === false || isBlockedMutationName(toolName)) {
    throw new Error('为保障生产安全，MCP 扩展通道当前仅允许执行只读查询类工具，变更操作请使用内置 HITL 审批流程。');
  }
}

export function isReadOnlyMcpTool(toolName: string, rawTool?: RawMcpTool): boolean {
  try {
    assertReadOnlyMcpTool(toolName, rawTool);
    return true;
  } catch {
    return false;
  }
}

export function filterReadOnlyMcpTools(server: Pick<McpServerConfig, 'id' | 'name'>, rawTools: unknown): McpToolInfo[] {
  if (!Array.isArray(rawTools)) return [];
  const rawByName = new Map<string, RawMcpTool>();
  for (const item of rawTools) {
    if (item && typeof item === 'object' && typeof (item as RawMcpTool).name === 'string') {
      rawByName.set(((item as RawMcpTool).name as string).trim(), item as RawMcpTool);
    }
  }
  return normalizeMcpTools(server, rawTools).filter(tool => isReadOnlyMcpTool(tool.name, rawByName.get(tool.name)));
}

export function sanitizeMcpToolAlias(index: number, toolName: string): string {
  const cleaned = toolName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return `mcp_${index}_${cleaned || 'tool'}`;
}

type JsonRpcEnvelope = {
  id?: unknown;
  error?: { message?: unknown; code?: unknown };
  result?: unknown;
};

function extractSsePayloads(rawText: string): string[] {
  const payloads: string[] = [];
  const blocks = rawText.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = block
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim())
      .filter(Boolean);
    if (dataLines.length === 0) continue;
    const joined = dataLines.join('\n');
    try {
      JSON.parse(joined);
      payloads.push(joined);
    } catch {
      payloads.push(...dataLines);
    }
  }
  return payloads;
}

export function parseJsonRpcResponse(rawText: string, expectedId: number): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error('MCP 服务未返回有效响应。');
  const hasSseData = trimmed.split(/\r?\n/).some(line => line.startsWith('data:'));
  const candidates = hasSseData ? extractSsePayloads(trimmed) : [trimmed];
  let matched: JsonRpcEnvelope | undefined;
  let sawMismatchedId = false;

  for (const candidate of candidates) {
    const raw = JSON.parse(candidate) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('MCP 服务未返回有效响应。');
    }
    const parsed = raw as JsonRpcEnvelope;
    // Ignore JSON-RPC server notification frames that carry no id.
    if (parsed.id === undefined) continue;
    if (parsed.id !== expectedId) {
      sawMismatchedId = true;
      continue;
    }
    matched = parsed;
    break;
  }

  if (!matched) {
    if (sawMismatchedId) throw new Error('MCP 响应编号不匹配。');
    throw new Error('MCP 服务未返回有效响应。');
  }
  if (matched.error) {
    const msg = typeof matched.error.message === 'string' ? matched.error.message : 'MCP 调用返回错误。';
    throw new Error(msg);
  }
  return matched.result;
}
