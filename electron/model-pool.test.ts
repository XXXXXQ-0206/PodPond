import { describe, expect, it } from 'vitest';
import {
  PoolAttemptError,
  buildCandidateQueue,
  executeWithPoolFailover,
  maskApiKey,
  migratePoolStore,
  parseBalanceResponse,
  splitKeyEntries,
  type PoolStore,
} from './model-pool';

describe('model pool migration & key helpers', () => {
  it('migrates legacy single-key profiles into multi-key pool cleanly', () => {
    const { store, migrated } = migratePoolStore(
      {
        activeId: 'p1',
        profiles: [
          {
            id: 'p1',
            name: 'DeepSeek',
            baseUrl: 'https://api.deepseek.com',
            model: 'deepseek-flash',
            encryptedKey: 'enc-1',
          },
        ],
      },
      () => 'sk-legacy1234567890abcd',
    );
    expect(migrated).toBe(true);
    expect(store.profiles[0].keys).toHaveLength(1);
    expect(store.profiles[0].keys[0].maskedKey).toBe('sk-le••••abcd');
    expect(store.profiles[0].activeKeyId).toBe(store.profiles[0].keys[0].id);
    expect(store.profiles[0].failoverEnabled).toBe(true);
  });

  it('splits pasted keys separated by lines or commas while preserving order and deduping', () => {
    expect(splitKeyEntries('sk-aaa111,\n  sk-bbb222 ; sk-aaa111\r\nsk-ccc333 ')).toEqual(['sk-aaa111', 'sk-bbb222', 'sk-ccc333']);
    expect(maskApiKey('sk-demo1234567890abcd')).toBe('sk-de••••abcd');
  });
});

describe('balance response parsing', () => {
  it('parses DeepSeek official /user/balance response accurately', () => {
    const info = parseBalanceResponse(
      200,
      JSON.stringify({
        is_available: true,
        balance_infos: [
          { currency: 'CNY', total_balance: '48.75', granted_balance: '8.75', topped_up_balance: '40.00' },
        ],
      }),
      '2026-11-27T06:00:00Z',
    );
    expect(info.supported).toBe(true);
    expect(info.available).toBe(true);
    expect(info.currency).toBe('CNY');
    expect(info.totalBalance).toBe('48.75');
    expect(info.grantedBalance).toBe('8.75');
    expect(info.toppedUpBalance).toBe('40.00');
  });

  it('marks unsupported custom endpoints cleanly without failing readiness', () => {
    const info = parseBalanceResponse(404, 'Not Found', '2026-11-27T06:00:00Z');
    expect(info.supported).toBe(false);
    expect(info.available).toBe(true);
  });

  it('treats HTTP 403 on /user/balance as balance-unavailable without disabling inference and preserves 401 as invalid', () => {
    const forbidden = parseBalanceResponse(403, 'Forbidden', '2026-11-27T06:00:00Z');
    expect(forbidden.supported).toBe(false);
    expect(forbidden.available).toBe(true);
    expect(forbidden.error).toContain('403');

    const unauthorized = parseBalanceResponse(401, 'Unauthorized', '2026-11-27T06:00:00Z');
    expect(unauthorized.supported).toBe(true);
    expect(unauthorized.available).toBe(false);
    expect(unauthorized.error).toContain('401');
  });
});

describe('same-provider key pool and cross-provider failover execution', () => {
  function sampleStore(): PoolStore {
    return {
      activeId: 'deepseek',
      profiles: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-flash',
          failoverEnabled: true,
          activeKeyId: 'ds-k1',
          keys: [
            { id: 'ds-k1', label: 'Key 1', maskedKey: 'sk-11••••1111', enabled: true, status: 'ready', encryptedKey: 'c1' },
            { id: 'ds-k2', label: 'Key 2', maskedKey: 'sk-22••••2222', enabled: true, status: 'ready', encryptedKey: 'c2' },
          ],
        },
        {
          id: 'backup-qwen',
          name: 'Qwen 备用',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          model: 'qwen-plus',
          failoverEnabled: true,
          activeKeyId: 'qw-k1',
          keys: [
            { id: 'qw-k1', label: 'Key 1', maskedKey: 'sk-33••••3333', enabled: true, status: 'ready', encryptedKey: 'c3' },
          ],
        },
      ],
    };
  }

  it('automatically switches from exhausted key to next key in the same provider pool and persists pointer', async () => {
    const store = sampleStore();
    const tried: string[] = [];
    let persistedCount = 0;

    const result = await executeWithPoolFailover(
      store,
      async ({ profile, keyEntry }) => {
        tried.push(`${profile.id}:${keyEntry.id}`);
        if (keyEntry.id === 'ds-k1') {
          throw new PoolAttemptError('Payment Required', { statusCode: 402, responseBody: '{"error":"insufficient_balance"}' });
        }
        return 'ok-from-ds-k2';
      },
      {
        persistStore: async () => {
          persistedCount += 1;
        },
      },
    );

    expect(tried).toEqual(['deepseek:ds-k1', 'deepseek:ds-k2']);
    expect(result.value).toBe('ok-from-ds-k2');
    expect(result.usedProfileId).toBe('deepseek');
    expect(result.usedKeyId).toBe('ds-k2');
    expect(result.switchedFrom).toBe('DeepSeek/Key 1');
    expect(store.profiles[0].keys[0].status).toBe('exhausted');
    expect(store.profiles[0].activeKeyId).toBe('ds-k2');
    expect(persistedCount).toBe(1);
    expect(buildCandidateQueue(store).map(c => `${c.profile.id}:${c.keyEntry.id}`)).toEqual([
      'deepseek:ds-k2',
      'backup-qwen:qw-k1',
    ]);
  });

  it('switches across providers when all keys of the primary provider are exhausted', async () => {
    const store = sampleStore();
    const tried: string[] = [];

    const result = await executeWithPoolFailover(store, async ({ profile, keyEntry }) => {
      tried.push(`${profile.id}:${keyEntry.id}`);
      if (profile.id === 'deepseek') {
        throw new PoolAttemptError('Quota exceeded', { statusCode: 429, responseBody: '{"error":"insufficient_quota"}' });
      }
      return 'ok-from-backup-qwen';
    });

    expect(tried).toEqual(['deepseek:ds-k1', 'deepseek:ds-k2', 'backup-qwen:qw-k1']);
    expect(result.value).toBe('ok-from-backup-qwen');
    expect(result.usedProfileId).toBe('backup-qwen');
    expect(result.switchedFrom).toBe('DeepSeek/Key 1');
    expect(store.activeId).toBe('backup-qwen');
    expect(store.profiles[0].keys.every(k => k.status === 'exhausted')).toBe(true);
  });

  it('skips remaining keys of a provider on 5xx outage and immediately fails over to the next provider', async () => {
    const store = sampleStore();
    const tried: string[] = [];

    const result = await executeWithPoolFailover(store, async ({ profile, keyEntry }) => {
      tried.push(`${profile.id}:${keyEntry.id}`);
      if (profile.id === 'deepseek') {
        throw new PoolAttemptError('Bad Gateway', { statusCode: 502 });
      }
      return 'ok-from-backup';
    });

    expect(tried).toEqual(['deepseek:ds-k1', 'backup-qwen:qw-k1']);
    expect(result.usedProfileId).toBe('backup-qwen');
  });

  it('short-circuits immediately on AbortSignal cancellation without tainting keys or failing over', async () => {
    const store = sampleStore();
    const controller = new AbortController();
    const tried: string[] = [];
    let persistedCount = 0;

    await expect(
      executeWithPoolFailover(
        store,
        async ({ profile, keyEntry }) => {
          tried.push(`${profile.id}:${keyEntry.id}`);
          controller.abort();
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          throw err;
        },
        {
          signal: controller.signal,
          persistStore: async () => {
            persistedCount += 1;
          },
        } as Parameters<typeof executeWithPoolFailover>[2],
      ),
    ).rejects.toThrow();

    expect(tried).toEqual(['deepseek:ds-k1']);
    expect(persistedCount).toBe(0);
    expect(store.profiles[0].keys[0].status).toBe('ready');
    expect(store.profiles[0].keys[0].lastError).toBeUndefined();
    expect(store.profiles[1].keys[0].lastError).toBeUndefined();
  });
});
