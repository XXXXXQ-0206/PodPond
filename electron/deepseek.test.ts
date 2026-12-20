import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PoolStore } from './model-pool';

const { ipcHandlers, mockFetch } = vi.hoisted(() => ({
  ipcHandlers: new Map<string, (event: unknown, arg?: unknown) => Promise<unknown>>(),
  mockFetch: vi.fn(),
}));

let tempDir = '';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? tempDir : os.tmpdir()),
  },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, arg?: unknown) => Promise<unknown>) => {
      ipcHandlers.set(channel, handler);
    },
  },
  net: {
    fetch: (...args: unknown[]) => mockFetch(...args),
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8'),
  },
}));

import { registerDeepSeek } from './deepseek';

function enc(secret: string): string {
  return Buffer.from(secret, 'utf8').toString('base64');
}

async function seedStore(store: PoolStore) {
  const dir = path.join(tempDir, 'model-api');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'profiles.json'), JSON.stringify(store), 'utf8');
}

async function readStore(): Promise<PoolStore> {
  return JSON.parse(await fs.readFile(path.join(tempDir, 'model-api', 'profiles.json'), 'utf8')) as PoolStore;
}

function twoProviderStore(activeId: 'official' | 'qwen' = 'qwen'): PoolStore {
  return {
    activeId,
    profiles: [
      {
        id: 'official',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        failoverEnabled: true,
        activeKeyId: 'ds-1',
        keys: [
          { id: 'ds-1', label: 'Key 1', maskedKey: 'sk-ds••••0001', enabled: true, status: 'ready', encryptedKey: enc('sk-ds-key-1') },
        ],
      },
      {
        id: 'qwen',
        name: 'Qwen',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        model: 'qwen-plus',
        failoverEnabled: true,
        activeKeyId: 'qw-1',
        keys: [
          { id: 'qw-1', label: 'Key 1', maskedKey: 'sk-qw••••0001', enabled: true, status: 'ready', encryptedKey: enc('sk-qw-key-1') },
          { id: 'qw-2', label: 'Key 2', maskedKey: 'sk-qw••••0002', enabled: true, status: 'ready', encryptedKey: enc('sk-qw-key-2') },
        ],
      },
    ],
  };
}

describe('DeepSeek & model pool runtime orchestration', () => {
  beforeEach(async () => {
    ipcHandlers.clear();
    mockFetch.mockReset();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'podpond-ds-test-'));
  });

  afterEach(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      tempDir = '';
    }
  });

  it('switches to official DeepSeek profile in setActiveModel without overwriting active third-party profile', async () => {
    await seedStore(twoProviderStore('qwen'));
    mockFetch.mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const relayModel = registerDeepSeek(() => true);
    const catalog = await relayModel.setActiveModel!('deepseek-pro');

    const stored = await readStore();
    expect(stored.activeId).toBe('official');
    expect(stored.profiles.find(p => p.id === 'official')?.model).toBe('deepseek-pro');
    expect(stored.profiles.find(p => p.id === 'qwen')?.model).toBe('qwen-plus');
    expect(catalog.activeModel).toBe('deepseek-pro');
  });

  it('routes per-request official model overrides to official profile, preserves backup model names on failover, and does not mutate global activeId', async () => {
    await seedStore(twoProviderStore('qwen'));
    const requestedCalls: Array<{ url: string; model: string }> = [];

    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      requestedCalls.push({ url, model: body.model ?? '' });
      if (url.startsWith('https://api.deepseek.com')) {
        return new Response(JSON.stringify({
          model: 'deepseek-reasoner',
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'optimized by deepseek' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('should not hit qwen', { status: 500 });
    });

    const relayModel = registerDeepSeek(() => true);

    // 1. Third-party Qwen active, per-request override asks for deepseek-pro -> routes to official DeepSeek
    const optRes = await relayModel.optimizePrompt!(
      { systemPrompt: 'sys', userInput: 'check pod', model: 'deepseek-pro' },
      new AbortController().signal,
    );
    expect(optRes.text).toBe('optimized by deepseek');
    expect(requestedCalls).toEqual([
      { url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-reasoner' },
    ]);
    expect((await readStore()).activeId).toBe('qwen');

    // 2. relayModel.run with requested_model='deepseek-pro' fails on official DeepSeek -> failover to Qwen must send qwen-plus
    requestedCalls.length = 0;
    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      requestedCalls.push({ url, model: body.model ?? '' });
      if (url.startsWith('https://api.deepseek.com')) {
        return new Response('bad gateway', { status: 502 });
      }
      return new Response(JSON.stringify({
        model: 'qwen-plus',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'fallback ok' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    const runRes = await relayModel.run(
      {
        messages: [{ role: 'user', content: 'check' }],
        max_tokens: 128,
        requested_model: 'deepseek-pro',
      },
      new AbortController().signal,
    ) as { choices: Array<{ message: { content: string } }> };
    expect(runRes.choices[0].message.content).toBe('fallback ok');
    expect(requestedCalls).toEqual([
      { url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-reasoner' },
      { url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen-plus' },
    ]);

    // 3. Official active, per-request override asks for qwen-plus; first qwen key 401 triggers persistence -> global activeId stays official
    await seedStore(twoProviderStore('official'));
    requestedCalls.length = 0;
    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      requestedCalls.push({ url, model: body.model ?? '' });
      if (headers.Authorization === 'Bearer sk-qw-key-1') {
        return new Response('unauthorized', { status: 401 });
      }
      return new Response(JSON.stringify({
        model: 'qwen-plus',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'qwen key2 ok' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    const optQwen = await relayModel.optimizePrompt!(
      { systemPrompt: 'sys', userInput: 'check pod', model: 'qwen-plus' },
      new AbortController().signal,
    );
    expect(optQwen.text).toBe('qwen key2 ok');
    const afterOverrideStore = await readStore();
    expect(afterOverrideStore.activeId).toBe('official');
    expect(afterOverrideStore.profiles.find(p => p.id === 'qwen')?.keys[0].status).toBe('invalid');
  });

  it('does not mark key exhausted on /user/balance 403 and marks invalid on /user/balance 401', async () => {
    await seedStore(twoProviderStore('qwen'));
    mockFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/chat/completions')) {
        return new Response(JSON.stringify({
          model: 'qwen-plus',
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/user/balance')) {
        return new Response('Forbidden', { status: 403 });
      }
      return new Response('not found', { status: 404 });
    });

    const relayModel = registerDeepSeek(() => true);
    const testHandler = ipcHandlers.get('model:test')!;
    await testHandler({}, { id: 'qwen', keyId: 'qw-1' });

    const after403 = await readStore();
    const qw1 = after403.profiles.find(p => p.id === 'qwen')!.keys.find(k => k.id === 'qw-1')!;
    expect(qw1.status).toBe('ready');
    expect(qw1.balance?.supported).toBe(false);
    expect(qw1.balance?.available).toBe(true);
    expect(await relayModel.available()).toBe(true);

    // Refresh balances returning 401 should mark key invalid, not exhausted
    mockFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/user/balance')) {
        return new Response('Unauthorized', { status: 401 });
      }
      return new Response('not found', { status: 404 });
    });
    const refreshHandler = ipcHandlers.get('model:refresh-balances')!;
    await refreshHandler({}, { profileId: 'qwen', keyId: 'qw-1' });
    const after401 = await readStore();
    const qw1After401 = after401.profiles.find(p => p.id === 'qwen')!.keys.find(k => k.id === 'qw-1')!;
    expect(qw1After401.status).toBe('invalid');
  });

  it('aborts streaming optimization on renderer destruction without tainting keys and bounds SSE line buffer', async () => {
    await seedStore(twoProviderStore('official'));
    let capturedSignal: AbortSignal | undefined;
    let fetchCalls = 0;

    mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      fetchCalls += 1;
      capturedSignal = init?.signal as AbortSignal;
      return await new Promise<Response>((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    });

    registerDeepSeek(() => true);
    const streamHandler = ipcHandlers.get('model:optimize-prompt-stream')!;
    const senderEmitter = new EventEmitter();
    let destroyed = false;
    const fakeEvent = {
      sender: Object.assign(senderEmitter, {
        isDestroyed: () => destroyed,
        send: vi.fn(),
      }),
    };

    const pending = streamHandler(fakeEvent, {
      requestId: 'req-1',
      systemPrompt: 'sys',
      userInput: 'check',
      timeoutMs: 3000,
    });

    await vi.waitFor(() => expect(capturedSignal).toBeDefined());
    destroyed = true;
    senderEmitter.emit('destroyed');
    expect(capturedSignal?.aborted).toBe(true);

    await expect(pending).rejects.toThrow();
    expect(fetchCalls).toBe(1);
    const storedAfterAbort = await readStore();
    expect(storedAfterAbort.profiles[0].keys[0].lastError).toBeUndefined();
    expect(storedAfterAbort.profiles[1].keys[0].lastError).toBeUndefined();

    // Unbounded newline-free SSE stream must error and cancel reader
    let cancelled = false;
    const hugeChunk = new TextEncoder().encode('data: ' + 'a'.repeat(300 * 1024));
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(hugeChunk);
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    mockFetch.mockResolvedValue(new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    }));

    const fakeEvent2 = {
      sender: Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        send: vi.fn(),
      }),
    };
    await expect(streamHandler(fakeEvent2, {
      requestId: 'req-2',
      systemPrompt: 'sys',
      userInput: 'check',
    })).rejects.toThrow();
    expect(cancelled).toBe(true);
  });

  it('bounds oversized non-streaming chat completion JSON bodies and cancels the underlying stream', async () => {
    await seedStore(twoProviderStore('official'));
    let cancelled = false;
    const chunk = new TextEncoder().encode('x'.repeat(1024 * 1024));
    let produced = 0;
    const hugeJsonStream = () => new ReadableStream<Uint8Array>({
      pull(controller) {
        if (produced >= 6) {
          controller.close();
          return;
        }
        produced += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    mockFetch.mockImplementation(async () => new Response(hugeJsonStream(), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    const relayModel = registerDeepSeek(() => true);
    await expect(relayModel.optimizePrompt!(
      { systemPrompt: 'sys', userInput: 'check', model: 'deepseek-flash' },
      new AbortController().signal,
    )).rejects.toThrow();
    expect(cancelled).toBe(true);
  });
});
