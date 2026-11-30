export type ToolSource = 'kubernetes' | 'prometheus' | 'spill' | 'router' | 'policy' | 'mcp' | 'workspace' | 'terminal';
export type ToolObservation = 'readiness' | 'events' | 'logs' | 'rollout' | 'endpoints' | 'metrics';

export interface ToolCapability {
  id: string;
  label: string;
  description: string;
  source: ToolSource;
  risk: 'read' | 'dispatch' | 'guarded' | 'approval';
  state: 'available' | 'unavailable';
  reason?: string;
  observation?: ToolObservation;
  traceNames?: string[];
  schema?: Record<string, string>;
  mcpServerId?: string;
  mcpServerName?: string;
  mcpToolName?: string;
}

export interface RemoteMcpTool {
  serverId: string;
  serverName: string;
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface ToolInventory {
  tools: ToolCapability[];
  targets: string[];
  mcpTools?: RemoteMcpTool[];
}

export interface ToolRun {
  toolId: string;
  target: string;
  summary: string;
  result: unknown;
  durationMs: number;
  observedAt: string;
}
