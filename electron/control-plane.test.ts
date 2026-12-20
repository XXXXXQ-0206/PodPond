import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { ipcHandlers, mockFetch, beforeQuitListeners } = vi.hoisted(() => ({
  ipcHandlers: new Map<string, (event: unknown, arg?: unknown) => unknown>(),
  mockFetch: vi.fn(),
  beforeQuitListeners: [] as Array<() => void>,
}));

let tempDir = '';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? tempDir : os.tmpdir()),
    once: (event: string, listener: () => void) => {
      if (event === 'before-quit') beforeQuitListeners.push(listener);
    },
  },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, arg?: unknown) => unknown) => {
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
  shell: {
    openExternal: vi.fn(),
  },
}));

import { registerControlPlane } from './control-plane';

function enc(secret: string): string {
  return Buffer.from(secret, 'utf8').toString('base64');
}

async function seedConnection(payload: Record<string, unknown>) {
  const dir = path.join(tempDir, 'control-plane');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'connection.json'), JSON.stringify(payload), 'utf8');
}

async function readConnection(): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(path.join(tempDir, 'control-plane', 'connection.json'), 'utf8')) as Record<string, unknown>;
}

const dummyRelayModel = {
  available: async () => true,
  run: async () => ({ choices: [] }),
};

describe('control plane IPC runtime', () => {
  beforeEach(async () => {
    ipcHandlers.clear();
    mockFetch.mockReset();
    beforeQuitListeners.length = 0;
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'podpond-cp-test-'));
  });

  afterEach(async () => {
    for (const listener of beforeQuitListeners) listener();
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      tempDir = '';
    }
  });

  it('honors optimizePrompt timeoutMs above the 15s default', async () => {
    await seedConnection({
      config: { apiUrl: 'http://127.0.0.1:8000/api/v1', issuer: '', clientId: '' },
      credential: { kind: 'local', encrypted: enc('local-token') },
    });
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    mockFetch.mockResolvedValue(new Response(JSON.stringify({ text: 'ok', model: 'deepseek-flash', latencyMs: 12 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    registerControlPlane(() => true, dummyRelayModel);
    const requestHandler = ipcHandlers.get('podpond:control-plane:request')!;
    const result = await requestHandler({}, {
      operation: 'optimizePrompt',
      input: {
        systemPrompt: 'sys',
        userInput: 'check',
        timeoutMs: 90_000,
      },
    });
    expect(result).toEqual({ text: 'ok', model: 'deepseek-flash', latencyMs: 12 });
    expect(timeoutSpy).toHaveBeenCalledWith(95_000);
  });

  it('revokes enrolled relay device on logout even after invalidate() increments revision', async () => {
    const deviceId = 'a'.repeat(32);
    await seedConnection({
      config: { apiUrl: 'http://127.0.0.1:8000/api/v1', issuer: '', clientId: '' },
      credential: { kind: 'local', encrypted: enc('local-token') },
      relayDevice: { id: deviceId, encrypted: enc('B'.repeat(43)) },
    });
    const revokedUrls: string[] = [];
    mockFetch.mockImplementation(async (url: string) => {
      revokedUrls.push(url);
      return new Response(null, { status: 204 });
    });

    registerControlPlane(() => true, dummyRelayModel);
    const logoutHandler = ipcHandlers.get('podpond:control-plane:logout')!;
    await logoutHandler({}, undefined);

    await vi.waitFor(() => {
      expect(revokedUrls).toContain(`http://127.0.0.1:8000/api/v1/relay/devices/${deviceId}/revoke`);
    });
  });

  it('clears persisted relayDevice when /relay/session-ticket returns 403', async () => {
    const deviceId = 'b'.repeat(32);
    await seedConnection({
      config: { apiUrl: 'http://127.0.0.1:8000/api/v1', issuer: '', clientId: '' },
      credential: { kind: 'local', encrypted: enc('local-token') },
      relayEnabled: true,
      relayDevice: { id: deviceId, encrypted: enc('C'.repeat(43)) },
    });
    mockFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/relay/session-ticket')) {
        return new Response('revoked', { status: 403 });
      }
      return new Response('not found', { status: 404 });
    });

    registerControlPlane(() => true, dummyRelayModel);
    await vi.waitFor(async () => {
      const saved = await readConnection();
      expect(saved.relayDevice).toBeUndefined();
    });
  });

  it('emits auth_expired and stops stream when OIDC refresh returns 400 invalid_grant', async () => {
    const issuer = 'https://oidc.example.test';
    await seedConnection({
      config: { apiUrl: 'https://podpond.example.test/api/v1', issuer, clientId: 'podpond-desktop' },
      credential: { kind: 'refresh', encrypted: enc('expired-refresh-token') },
    });
    mockFetch.mockImplementation(async (url: string) => {
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return new Response(JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === `${issuer}/token`) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      return new Response('unexpected', { status: 500 });
    });

    registerControlPlane(() => true, dummyRelayModel);
    const startStream = ipcHandlers.get('podpond:control-plane:start-stream')!;
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const senderEmitter = new EventEmitter();
    const fakeEvent = {
      sender: Object.assign(senderEmitter, {
        id: 1,
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => {
          sent.push({ channel, payload });
        },
      }),
    };

    startStream(fakeEvent, { id: 'stream-1', options: {} });
    await vi.waitFor(() => {
      expect(sent.map(item => item.payload)).toEqual([
        { type: 'status', status: 'connecting' },
        { type: 'auth_expired' },
        { type: 'status', status: 'disconnected' },
      ]);
    });
  });
});
