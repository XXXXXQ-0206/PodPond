import { randomUUID } from 'node:crypto';
import type { KeyBalanceInfo, ModelPoolKey, ModelProfile, PoolKeyStatus } from '../src/types/model';

export interface StoredPoolKey extends ModelPoolKey {
  encryptedKey: string;
}

export interface StoredModelProfile {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  failoverEnabled: boolean;
  activeKeyId: string | null;
  keys: StoredPoolKey[];
}

export interface PoolStore {
  activeId: string | null;
  profiles: StoredModelProfile[];
}

export interface LegacyStoredProfile {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  encryptedKey?: string;
  failoverEnabled?: boolean;
  activeKeyId?: string | null;
  keys?: StoredPoolKey[];
}

export interface CandidateAttempt {
  profile: StoredModelProfile;
  keyEntry: StoredPoolKey;
  isPrimaryProfile: boolean;
  isPreferredKey: boolean;
}

export interface FailureClassification {
  kind: 'exhausted' | 'invalid' | 'rate_limited' | 'provider_error';
  keyStatus: PoolKeyStatus;
  scope: 'key' | 'provider';
  cooldownMs?: number;
  detail: string;
}

export class PoolAttemptError extends Error {
  readonly statusCode: number;
  readonly responseBody: string;
  readonly isNetworkError: boolean;

  constructor(message: string, opts?: { statusCode?: number; responseBody?: string; isNetworkError?: boolean }) {
    super(message);
    this.statusCode = opts?.statusCode ?? 0;
    this.responseBody = opts?.responseBody ?? '';
    this.isNetworkError = Boolean(opts?.isNetworkError);
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: unknown; code?: unknown };
  return err.name === 'AbortError' || err.code === 'ABORT_ERR';
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === 'string' && reason ? reason : '请求已取消。');
  err.name = 'AbortError';
  return err;
}

export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '••••';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  const prefixLen = trimmed.startsWith('sk-') ? 5 : 4;
  return `${trimmed.slice(0, prefixLen)}••••${trimmed.slice(-4)}`;
}

export function splitKeyEntries(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[\r\n,;，；\s]+/)) {
    const cleaned = part.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function migratePoolStore(
  raw: { activeId?: string | null; profiles?: LegacyStoredProfile[] } | null | undefined,
  tryDecryptMask?: (encryptedKey: string) => string | null,
): { store: PoolStore; migrated: boolean } {
  const profilesInput = Array.isArray(raw?.profiles) ? raw.profiles : [];
  let migrated = false;
  const profiles: StoredModelProfile[] = [];

  for (const entry of profilesInput) {
    if (!entry || typeof entry !== 'object') continue;
    if (Array.isArray(entry.keys) && entry.keys.length > 0) {
      const normalizedKeys: StoredPoolKey[] = entry.keys
        .filter((k): k is StoredPoolKey => Boolean(k && typeof k.encryptedKey === 'string'))
        .map((k, index) => ({
          id: typeof k.id === 'string' && k.id ? k.id : randomUUID(),
          label: typeof k.label === 'string' && k.label.trim() ? k.label.trim() : `Key ${index + 1}`,
          maskedKey: typeof k.maskedKey === 'string' && k.maskedKey ? k.maskedKey : 'sk-••••',
          enabled: k.enabled !== false,
          status: k.status ?? 'ready',
          ...(typeof k.cooldownUntil === 'number' ? { cooldownUntil: k.cooldownUntil } : {}),
          ...(typeof k.lastError === 'string' ? { lastError: k.lastError } : {}),
          ...(typeof k.lastUsedAt === 'string' ? { lastUsedAt: k.lastUsedAt } : {}),
          ...(k.balance ? { balance: k.balance } : {}),
          encryptedKey: k.encryptedKey,
        }));
      const validActiveKey = normalizedKeys.some(k => k.id === entry.activeKeyId)
        ? entry.activeKeyId!
        : (normalizedKeys.find(k => k.enabled)?.id ?? normalizedKeys[0]?.id ?? null);
      if (validActiveKey !== entry.activeKeyId || typeof entry.failoverEnabled !== 'boolean') migrated = true;
      profiles.push({
        id: entry.id,
        name: entry.name,
        baseUrl: entry.baseUrl,
        model: entry.model,
        failoverEnabled: entry.failoverEnabled !== false,
        activeKeyId: validActiveKey,
        keys: normalizedKeys,
      });
      continue;
    }

    if (typeof entry.encryptedKey === 'string' && entry.encryptedKey) {
      migrated = true;
      const decrypted = tryDecryptMask ? tryDecryptMask(entry.encryptedKey) : null;
      const keyId = randomUUID();
      profiles.push({
        id: entry.id,
        name: entry.name,
        baseUrl: entry.baseUrl,
        model: entry.model,
        failoverEnabled: entry.failoverEnabled !== false,
        activeKeyId: keyId,
        keys: [{
          id: keyId,
          label: 'Key 1',
          maskedKey: decrypted ? maskApiKey(decrypted) : '••••',
          enabled: true,
          status: 'ready',
          encryptedKey: entry.encryptedKey,
        }],
      });
    } else {
      migrated = true;
      profiles.push({
        id: entry.id,
        name: entry.name,
        baseUrl: entry.baseUrl,
        model: entry.model,
        failoverEnabled: entry.failoverEnabled !== false,
        activeKeyId: null,
        keys: [],
      });
    }
  }

  const activeId = profiles.some(p => p.id === raw?.activeId) ? raw!.activeId! : (profiles[0]?.id ?? null);
  if (activeId !== (raw?.activeId ?? null)) migrated = true;
  return { store: { activeId, profiles }, migrated };
}

export function publicProfileView(profile: StoredModelProfile): ModelProfile {
  return {
    id: profile.id,
    name: profile.name,
    baseUrl: profile.baseUrl,
    model: profile.model,
    hasKey: profile.keys.some(k => Boolean(k.encryptedKey) && k.enabled),
    failoverEnabled: profile.failoverEnabled,
    activeKeyId: profile.activeKeyId,
    keys: profile.keys.map(k => ({
      id: k.id,
      label: k.label,
      maskedKey: k.maskedKey,
      enabled: k.enabled,
      status: k.status,
      ...(k.cooldownUntil !== undefined ? { cooldownUntil: k.cooldownUntil } : {}),
      ...(k.lastError !== undefined ? { lastError: k.lastError } : {}),
      ...(k.lastUsedAt !== undefined ? { lastUsedAt: k.lastUsedAt } : {}),
      ...(k.balance !== undefined ? { balance: k.balance } : {}),
    })),
  };
}

export function isKeyEligible(key: StoredPoolKey, now = Date.now()): boolean {
  if (!key.enabled || !key.encryptedKey) return false;
  if (key.status === 'invalid' || key.status === 'exhausted') return false;
  if (key.status === 'rate_limited' && typeof key.cooldownUntil === 'number' && key.cooldownUntil > now) {
    return false;
  }
  return true;
}

function orderedKeysForProfile(profile: StoredModelProfile, now: number): StoredPoolKey[] {
  if (profile.keys.length === 0) return [];
  const startIdx = profile.activeKeyId ? profile.keys.findIndex(k => k.id === profile.activeKeyId) : 0;
  const pivot = startIdx >= 0 ? startIdx : 0;
  const rotated = [...profile.keys.slice(pivot), ...profile.keys.slice(0, pivot)];
  return rotated.filter(k => isKeyEligible(k, now));
}

export function buildCandidateQueue(store: PoolStore, now = Date.now()): CandidateAttempt[] {
  if (store.profiles.length === 0) return [];
  const activeProfile = store.profiles.find(p => p.id === store.activeId) ?? store.profiles[0];
  if (!activeProfile) return [];

  const profileOrder = activeProfile.failoverEnabled
    ? [activeProfile, ...store.profiles.filter(p => p.id !== activeProfile.id)]
    : [activeProfile];

  const queue: CandidateAttempt[] = [];
  for (const profile of profileOrder) {
    const isPrimaryProfile = profile.id === activeProfile.id;
    const keys = orderedKeysForProfile(profile, now);
    for (const keyEntry of keys) {
      queue.push({
        profile,
        keyEntry,
        isPrimaryProfile,
        isPreferredKey: isPrimaryProfile && keyEntry.id === (profile.activeKeyId ?? keys[0]?.id),
      });
    }
  }
  return queue;
}

const QUOTA_EXHAUSTED_RE = /insufficient[_\s-]?(?:balance|quota|funds|credit)|exceeded\s+your\s+current\s+quota|arrears|余额不足|欠费|额度不足|用完/i;

export function classifyProviderFailure(error: unknown): FailureClassification {
  if (error instanceof PoolAttemptError) {
    const body = error.responseBody || error.message;
    if (error.statusCode === 402 || ((error.statusCode === 400 || error.statusCode === 403 || error.statusCode === 429) && QUOTA_EXHAUSTED_RE.test(body))) {
      return { kind: 'exhausted', keyStatus: 'exhausted', scope: 'key', detail: '余额不足，已标记用尽' };
    }
    if (error.statusCode === 401 || error.statusCode === 403) {
      return { kind: 'invalid', keyStatus: 'invalid', scope: 'key', detail: `HTTP ${error.statusCode} · 密钥无效或无权限` };
    }
    if (error.statusCode === 429) {
      return { kind: 'rate_limited', keyStatus: 'rate_limited', scope: 'key', cooldownMs: 60_000, detail: 'HTTP 429 · 触发限流，已暂切备用' };
    }
    if (error.isNetworkError || error.statusCode >= 500 || error.statusCode === 404) {
      return {
        kind: 'provider_error',
        keyStatus: 'error',
        scope: 'provider',
        detail: error.statusCode ? `HTTP ${error.statusCode} · 供应商服务异常` : '网络连接或请求超时',
      };
    }
  }
  return {
    kind: 'provider_error',
    keyStatus: 'error',
    scope: 'provider',
    detail: error instanceof Error ? error.message : '模型请求失败',
  };
}

export function parseBalanceResponse(statusCode: number, bodyText: string, checkedAt: string): KeyBalanceInfo {
  if (statusCode === 401) {
    return {
      supported: true,
      available: false,
      checkedAt,
      error: '密钥无效 (401)',
    };
  }
  if (statusCode === 403) {
    return {
      supported: false,
      available: true,
      checkedAt,
      error: '无查询权限 (403)',
    };
  }
  if (statusCode === 404 || statusCode === 405 || statusCode === 501) {
    return { supported: false, available: true, checkedAt };
  }
  if (statusCode < 200 || statusCode >= 300) {
    return { supported: false, available: true, checkedAt, error: `余额接口返回 HTTP ${statusCode}` };
  }

  try {
    const payload = JSON.parse(bodyText) as Record<string, unknown>;
    if (Array.isArray(payload.balance_infos)) {
      const infos = payload.balance_infos as Array<Record<string, unknown>>;
      const chosen = infos.find(item => Number(item.total_balance ?? 0) > 0) ?? infos[0];
      const total = chosen && chosen.total_balance !== undefined ? String(chosen.total_balance) : '0.00';
      const available = Boolean(payload.is_available) && (infos.length === 0 || Number(total) > 0);
      return {
        supported: true,
        available,
        currency: chosen?.currency ? String(chosen.currency) : 'CNY',
        totalBalance: total,
        ...(chosen?.granted_balance !== undefined ? { grantedBalance: String(chosen.granted_balance) } : {}),
        ...(chosen?.topped_up_balance !== undefined ? { toppedUpBalance: String(chosen.topped_up_balance) } : {}),
        checkedAt,
      };
    }

    if (typeof payload.total_available === 'number' || typeof payload.total_granted === 'number') {
      const availableNum = Number(payload.total_available ?? 0);
      return {
        supported: true,
        available: availableNum > 0,
        currency: 'USD',
        totalBalance: availableNum.toFixed(2),
        ...(typeof payload.total_granted === 'number' ? { grantedBalance: payload.total_granted.toFixed(2) } : {}),
        checkedAt,
      };
    }
  } catch {
    // Non-JSON balance response means custom gateway endpoint differs from DeepSeek/OpenAI schemas.
  }

  return { supported: false, available: true, checkedAt };
}

export interface FailoverRunResult<T> {
  value: T;
  usedProfileId: string;
  usedProfileName: string;
  usedKeyId: string;
  usedKeyLabel: string;
  switchedFrom?: string;
  attempts: number;
  storeMutated: boolean;
}

export async function executeWithPoolFailover<T>(
  store: PoolStore,
  runner: (candidate: CandidateAttempt) => Promise<T>,
  opts?: {
    now?: () => number;
    signal?: AbortSignal;
    preserveActiveId?: boolean;
    persistStore?: (updated: PoolStore) => Promise<void>;
    onKeyExhausted?: (profile: StoredModelProfile, keyEntry: StoredPoolKey) => void;
  },
): Promise<FailoverRunResult<T>> {
  if (opts?.signal?.aborted) {
    throw createAbortError(opts.signal.reason);
  }
  const nowFn = opts?.now ?? Date.now;
  const queue = buildCandidateQueue(store, nowFn());
  if (queue.length === 0) {
    throw new Error('当前及备用供应商均无可用 API Key，请检查密钥余额或新增可用密钥。');
  }

  const skippedProviders = new Set<string>();
  const initial = queue[0];
  let storeMutated = false;
  let attempts = 0;
  let lastError: unknown;

  for (const candidate of queue) {
    if (opts?.signal?.aborted) {
      if (storeMutated && opts?.persistStore) {
        await opts.persistStore(store);
      }
      throw createAbortError(opts.signal.reason);
    }
    if (skippedProviders.has(candidate.profile.id)) continue;
    attempts += 1;
    try {
      const value = await runner(candidate);
      const nowIso = new Date(nowFn()).toISOString();
      if (candidate.keyEntry.status !== 'ready' || candidate.keyEntry.lastError || candidate.keyEntry.cooldownUntil) {
        candidate.keyEntry.status = 'ready';
        delete candidate.keyEntry.lastError;
        delete candidate.keyEntry.cooldownUntil;
        storeMutated = true;
      }
      candidate.keyEntry.lastUsedAt = nowIso;
      if (candidate.profile.activeKeyId !== candidate.keyEntry.id) {
        candidate.profile.activeKeyId = candidate.keyEntry.id;
        storeMutated = true;
      }
      if (!opts?.preserveActiveId && store.activeId !== candidate.profile.id) {
        store.activeId = candidate.profile.id;
        storeMutated = true;
      }
      const switched = candidate.profile.id !== initial.profile.id || candidate.keyEntry.id !== initial.keyEntry.id;
      if (storeMutated && opts?.persistStore) {
        await opts.persistStore(store);
      }
      return {
        value,
        usedProfileId: candidate.profile.id,
        usedProfileName: candidate.profile.name,
        usedKeyId: candidate.keyEntry.id,
        usedKeyLabel: candidate.keyEntry.label,
        ...(switched ? { switchedFrom: `${initial.profile.name}/${initial.keyEntry.label}` } : {}),
        attempts,
        storeMutated,
      };
    } catch (error) {
      if (opts?.signal?.aborted || isAbortError(error)) {
        if (storeMutated && opts?.persistStore) {
          await opts.persistStore(store);
        }
        throw opts?.signal?.aborted && !isAbortError(error) ? createAbortError(opts.signal.reason) : error;
      }
      lastError = error;
      const classification = classifyProviderFailure(error);
      if (classification.scope === 'provider') {
        skippedProviders.add(candidate.profile.id);
        candidate.keyEntry.lastError = classification.detail;
        storeMutated = true;
        continue;
      }
      candidate.keyEntry.status = classification.keyStatus;
      candidate.keyEntry.lastError = classification.detail;
      if (classification.cooldownMs) {
        candidate.keyEntry.cooldownUntil = nowFn() + classification.cooldownMs;
      } else {
        delete candidate.keyEntry.cooldownUntil;
      }
      storeMutated = true;
      if (classification.kind === 'exhausted' && opts?.onKeyExhausted) {
        opts.onKeyExhausted(candidate.profile, candidate.keyEntry);
      }
    }
  }

  if (storeMutated && opts?.persistStore) {
    await opts.persistStore(store);
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error('所有模型供应商与密钥均不可用。');
}
