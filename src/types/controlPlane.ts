import type { StreamOptions, ConsoleStreamEvent } from './stream';

export interface ControlPlaneConfig {
  apiUrl: string;
  issuer: string;
  clientId: string;
}

export interface ControlPlaneSession {
  subject: string;
  roles: string[];
  displayName?: string;
}

export interface ControlPlaneStatus {
  config: ControlPlaneConfig | null;
  session: ControlPlaneSession | null;
  loopbackDevelopment: boolean;
}

export type ModelRelayState = 'disabled' | 'waiting' | 'ready' | 'working' | 'unavailable';

export interface ModelRelayStatus {
  enabled: boolean;
  state: ModelRelayState;
}

export type ControlPlaneOperation =
  | 'getConsoleSnapshot' | 'getConsoleAvailability' | 'getThread' | 'getSessionHistory' | 'getSpillLog' | 'getPodLogs' | 'submitRouterTasks' | 'createDiagnosticTask' | 'cancelThread'
  | 'proposeScale' | 'proposeRemediation' | 'approveAction' | 'rejectAndReplan' | 'holdApproval'
  | 'getAuthorizationPolicy' | 'setAuthorizationPolicy'
  | 'getNotificationWebhook' | 'setNotificationWebhook' | 'testNotificationWebhook'
  | 'getLiveBenchmark'
  | 'listTools' | 'runTool' | 'callRelayMcp' | 'setActiveRelayModel' | 'optimizePrompt';

export type ControlPlaneStreamOptions = Pick<StreamOptions, 'threadId' | 'afterId'>;

export type ControlPlaneStreamMessage =
  | { type: 'event'; event: ConsoleStreamEvent }
  | { type: 'status'; status: 'connecting' | 'connected' | 'disconnected' }
  | { type: 'resync' }
  | { type: 'auth_expired' };

export type McpTransport = 'stdio' | 'http';

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  enabled: boolean;
}

export interface McpToolInfo {
  serverId: string;
  serverName: string;
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerState extends McpServerConfig {
  status: 'connected' | 'disabled' | 'error';
  error?: string;
  tools: McpToolInfo[];
}

export interface McpToolResult {
  serverId: string;
  toolName: string;
  content: unknown;
  isError?: boolean;
  durationMs: number;
}

export interface McpBridge {
  listServers(): Promise<McpServerState[]>;
  saveServer(input: Omit<McpServerConfig, 'id'> & { id?: string }): Promise<McpServerState[]>;
  removeServer(id: string): Promise<McpServerState[]>;
  refresh(): Promise<McpServerState[]>;
  callTool(serverId: string, toolName: string, args?: Record<string, unknown>): Promise<McpToolResult>;
}

export interface ControlPlaneBridge {
  getStatus(): Promise<ControlPlaneStatus>;
  configure(config: ControlPlaneConfig | null): Promise<ControlPlaneStatus>;
  login(): Promise<ControlPlaneStatus>;
  loginLocal(token: string): Promise<ControlPlaneStatus>;
  logout(): Promise<ControlPlaneStatus>;
  getRelayStatus(): Promise<ModelRelayStatus>;
  setRelayEnabled(enabled: boolean): Promise<ModelRelayStatus>;
  request(operation: ControlPlaneOperation, input?: unknown): Promise<unknown>;
  subscribe(options: ControlPlaneStreamOptions, onMessage: (message: ControlPlaneStreamMessage) => void): () => void;
}
