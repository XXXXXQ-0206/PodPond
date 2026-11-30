export interface KeyBalanceInfo {
  supported: boolean;
  available: boolean;
  currency?: string;
  totalBalance?: string;
  grantedBalance?: string;
  toppedUpBalance?: string;
  checkedAt: string;
  error?: string;
}

export type PoolKeyStatus = 'ready' | 'exhausted' | 'rate_limited' | 'invalid' | 'error';

export interface ModelPoolKey {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  status: PoolKeyStatus;
  cooldownUntil?: number;
  lastError?: string;
  lastUsedAt?: string;
  balance?: KeyBalanceInfo;
}

export interface ModelProfile {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  failoverEnabled: boolean;
  activeKeyId: string | null;
  keys: ModelPoolKey[];
}

export interface ProfileInput {
  id?: string;
  name: string;
  baseUrl: string;
  model: string;
  key?: string;
  keysText?: string;
  failoverEnabled?: boolean;
}

export interface AddPoolKeysInput {
  profileId: string;
  keysText: string;
  labelPrefix?: string;
  activateFirst?: boolean;
}

export interface McpToolUsageRecord {
  serverName: string;
  toolName: string;
  durationMs: number;
  isError?: boolean;
}

export interface ModelAnalysis {
  text: string;
  model: string;
  latencyMs: number;
  tokens?: number;
  mcpToolsUsed?: McpToolUsageRecord[];
  profileName?: string;
  keyLabel?: string;
  switchedFrom?: string;
}

export type PromptOptimizerReasoningEffort = 'off' | 'inherit' | 'low' | 'high' | 'max';

export interface PromptOptimizeInput {
  systemPrompt: string;
  userInput: string;
  model?: string;
  reasoningEffort?: PromptOptimizerReasoningEffort;
  maxOutputTokens?: number;
  timeoutMs?: number;
  stream?: boolean;
}

export interface PromptOptimizeResult {
  text: string;
  model: string;
  latencyMs: number;
}

export interface PromptOptimizeDelta {
  requestId: string;
  delta: string;
  accumulated: string;
}

export interface ModelApi {
  list(): Promise<{ activeId: string | null; profiles: ModelProfile[] }>;
  save(input: ProfileInput): Promise<void>;
  activate(id: string): Promise<void>;
  move(id: string, direction: 'up' | 'down'): Promise<void>;
  remove(id: string): Promise<void>;
  test(id: string, keyId?: string): Promise<{ model: string; latencyMs: number; balance?: KeyBalanceInfo }>;
  analyze(input: { context: string; image?: string }): Promise<ModelAnalysis>;
  optimizePrompt?(input: PromptOptimizeInput): Promise<PromptOptimizeResult>;
  optimizePromptStream?(input: PromptOptimizeInput & { requestId: string }): Promise<PromptOptimizeResult>;
  onOptimizePromptDelta?(listener: (chunk: PromptOptimizeDelta) => void): () => void;
  cancelOptimizePrompt?(requestId: string): Promise<void>;
  addKeys(input: AddPoolKeysInput): Promise<{ added: number; skippedDuplicates: number }>;
  activateKey(profileId: string, keyId: string): Promise<void>;
  setKeyEnabled(profileId: string, keyId: string, enabled: boolean): Promise<void>;
  removeKey(profileId: string, keyId: string): Promise<void>;
  setFailover(profileId: string, failoverEnabled: boolean): Promise<void>;
  refreshBalances(target?: { profileId?: string; keyId?: string }): Promise<{ updated: number }>;
}
