import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { app, ipcMain, net, safeStorage, shell, type IpcMainInvokeEvent } from 'electron';
import type { ControlPlaneConfig, ControlPlaneSession, ControlPlaneStatus, ControlPlaneStreamMessage, ModelRelayState, ModelRelayStatus } from '../src/types/controlPlane';
import type { ConsoleStreamEvent } from '../src/types/stream';
import { routerMessageError } from '../src/types/routerMessage';
import { identifier, isLoopback, parseConfig, readEvent, record, requestSpec, streamOptions, text } from './control-plane-protocol';
import { readBoundedJson, writeJsonAtomic } from './http-utils';
import { authorize, discover, exchangeTokens, OidcAuthError, token, type Tokens } from './oidc';
import type { McpRuntimeBridge } from './mcp-protocol';
import { relaySocket, runRelayLoop, type RelayMcpAdapter, type RelayModel } from './model-relay';
import { relayScope } from './model-relay-protocol';

type Stored = {
  config: ControlPlaneConfig | null;
  credential?: { kind: 'refresh' | 'local'; encrypted: string };
  relayEnabled?: true;
  relayDevice?: { id: string; encrypted: string };
};

const maxPayloadBytes = 16 * 1024 * 1024;
const responseTimeout = 15_000;

const readJson = (response: Response) => readBoundedJson(response, maxPayloadBytes, {
  requireJsonContentType: true,
  contentTypeError: '控制面回应格式无效。',
  sizeError: '控制面回应超出大小限制。',
});

class HttpFailure extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? '控制面拒绝访问，请检查登录和权限。' : '控制面请求失败 (' + status + ')。');
  }
}

export function registerControlPlane(
  trusted: (event: IpcMainInvokeEvent) => boolean,
  relayModel: RelayModel,
  onAlertNotice?: (notice: { title: string; body: string }) => void,
  useDevelopmentServer = false,
  mcpBridge?: McpRuntimeBridge,
): void {
  const relayMcp: RelayMcpAdapter | undefined = mcpBridge
    ? {
      listTools: () => mcpBridge.listConnectedTools(),
      callTool: (serverId, toolName, args) => mcpBridge.callReadOnlyTool(serverId, toolName, args),
      subscribe: listener => mcpBridge.subscribeTools(listener),
    }
    : undefined;
  const directory = path.join(app.getPath('userData'), 'control-plane');
  const file = path.join(directory, 'connection.json');
  const devApiUrl = useDevelopmentServer ? process.env.PODPOND_DEV_API_URL?.trim() : undefined;
  const devOperatorToken = useDevelopmentServer ? process.env.PODPOND_DEV_OPERATOR_TOKEN?.trim() : undefined;
  const devRelayFile = useDevelopmentServer && devApiUrl && devOperatorToken
    ? process.env.PODPOND_DEV_RELAY_FILE?.trim() || undefined
    : undefined;
  let devOverride: Stored | null = null;
  let devRelayPromise: Promise<Stored> | undefined;
  if (devApiUrl && devOperatorToken) {
    try {
      const devConfig = parseConfig({ apiUrl: devApiUrl, issuer: '', clientId: '' });
      if (isLoopback(devConfig.apiUrl)) {
        devOverride = {
          config: devConfig,
          credential: { kind: 'local', encrypted: encrypt(token(devOperatorToken)) },
          relayEnabled: true,
        };
        console.info('[control-plane] using isolated --dev control plane override:', devConfig.apiUrl);
      }
    } catch {
      devOverride = null;
    }
  }
  let storedPromise: Promise<Stored> | undefined;
  let access: Tokens | undefined;
  let revision = 0;
  let login: AbortController | undefined;
  let refresh: Promise<Tokens | undefined> | undefined;
  let saveQueue = Promise.resolve();
  let relay: AbortController | undefined;
  let relayState: ModelRelayState = 'disabled';
  let relayQuitting = false;
  const streams = new Map<string, { stop: () => void; senderId: number }>();

  function stored() {
    if (devOverride !== null) {
      if (!devRelayFile) return Promise.resolve(devOverride);
      devRelayPromise ??= (async (): Promise<Stored> => {
        try {
          const raw = record(JSON.parse(await readFile(devRelayFile, 'utf8')));
          const device = raw.relayDevice ? record(raw.relayDevice) : undefined;
          if (device && devOverride && !devOverride.relayDevice) {
            devOverride = {
              ...devOverride,
              relayDevice: { id: relayDeviceId(device.id), encrypted: text(device.encrypted, 4096) },
            };
          }
        } catch {
          // ignore missing or stale dev relay cache
        }
        return devOverride!;
      })();
      return devRelayPromise;
    }
    storedPromise ??= (async (): Promise<Stored> => {
      try {
        const value = record(JSON.parse(await readFile(file, 'utf8')));
        if (!value.config) return { config: null };
        const config = parseConfig(value.config);
        const relayPreference = value.relayEnabled === true ? { relayEnabled: true as const } : {};
        const device = value.relayDevice ? record(value.relayDevice) : undefined;
        const relayDevice = device ? { id: relayDeviceId(device.id), encrypted: text(device.encrypted, 4096) } : undefined;
        if (!value.credential) return { config, ...relayPreference, relayDevice };
        const credential = record(value.credential);
        if (credential.kind !== 'local' && credential.kind !== 'refresh') throw new Error('凭证类型无效。');
        return { config, ...relayPreference, relayDevice, credential: { kind: credential.kind, encrypted: text(credential.encrypted, 64 * 1024) } };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { config: null };
        storedPromise = undefined;
        throw new Error('无法读取本机控制面配置。');
      }
    })();
    return storedPromise;
  }

  async function currentState() {
    for (;;) {
      const epoch = revision;
      await saveQueue;
      const state = await stored();
      if (epoch === revision) return { state, epoch };
    }
  }

  function persist(value: Stored | ((previous: Stored) => Stored), expectedRevision: number) {
    const write = saveQueue.then(async () => {
      if (expectedRevision !== revision) throw new Error('控制面配置已更改。');
      const next = typeof value === 'function' ? value(await stored()) : value;
      if (devOverride !== null) {
        devOverride = next;
        devRelayPromise = Promise.resolve(next);
        if (devRelayFile) {
          if (next.relayDevice) {
            await writeJsonAtomic(devRelayFile, { relayDevice: next.relayDevice }).catch(() => undefined);
          } else {
            await rm(devRelayFile, { force: true }).catch(() => undefined);
          }
        }
        return;
      }
      await writeJsonAtomic(file, next, {
        beforeRename: () => {
          if (expectedRevision !== revision) throw new Error('控制面配置已更改。');
        },
      });
      storedPromise = Promise.resolve(next);
    });
    saveQueue = write.catch(() => undefined);
    return write;
  }

  function encrypt(value: string) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用。');
    return safeStorage.encryptString(value).toString('base64');
  }

  function storedToken(value: NonNullable<Stored['credential']>) {
    return token(safeStorage.decryptString(Buffer.from(value.encrypted, 'base64')));
  }

  function invalidate() {
    revision += 1;
    login?.abort();
    access = undefined;
    refresh = undefined;
    stopRelay();
    for (const stream of streams.values()) stream.stop();
    return revision;
  }

  async function acquireToken(state: Stored, activeRevision: number) {
    if (!state.config || login || activeRevision !== revision) return;
    if (access && access.expiresAt > Date.now() + 10_000) return access.access;
    if (!state.credential) return;
    if (state.credential.kind === 'local') return storedToken(state.credential);
    if (!refresh) {
      const pending = (async () => {
        const config = state.config!;
        const discovery = await discover(config, net.fetch);
        const updated = await exchangeTokens(discovery.token, new URLSearchParams({
          grant_type: 'refresh_token', client_id: config.clientId, refresh_token: storedToken(state.credential!),
        }), net.fetch);
        if (activeRevision !== revision) return;
        if (updated.refresh) {
          const credential = { kind: 'refresh' as const, encrypted: encrypt(updated.refresh) };
          await persist(previous => ({ ...previous, credential }), activeRevision);
        }
        if (activeRevision !== revision) return;
        access = updated;
        return updated;
      })();
      refresh = pending;
      void pending.finally(() => { if (refresh === pending) refresh = undefined; }).catch(() => undefined);
    }
    return (await refresh)?.access;
  }

  async function send(config: ControlPlaneConfig, bearer: string, operation: { path: string; body?: object },
    signal?: AbortSignal, device?: NonNullable<Stored['relayDevice']>) {
    return net.fetch(config.apiUrl + operation.path, {
      method: operation.body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + bearer,
        ...(operation.body && { 'Content-Type': 'application/json' }),
        ...(device && {
          'X-PodPond-Relay-Device': device.id,
          'X-PodPond-Relay-Token': safeStorage.decryptString(Buffer.from(device.encrypted, 'base64')),
        }),
        ...(device && (operation.path === '/relay/session-ticket' || operation.path === '/relay/claim') && {
          'X-PodPond-Relay-Scope': relayScope,
        }),
      },
      body: operation.body ? JSON.stringify(operation.body) : undefined,
      signal: signal ?? AbortSignal.timeout(responseTimeout),
      redirect: 'error',
      credentials: 'omit',
    });
  }

  function stopRelay() {
    relay?.abort();
    relay = undefined;
    relayState = 'disabled';
  }

  async function removeRemoteDevice(config: ControlPlaneConfig, bearer: string, id: string) {
    const response = await send(config, bearer, { path: '/relay/devices/' + id + '/revoke', body: {} }, AbortSignal.timeout(3000));
    await response.body?.cancel().catch(() => undefined);
  }

  type RevocationSnapshot = {
    config: ControlPlaneConfig;
    deviceId: string;
    bearer?: string;
    refreshToken?: string;
  };

  function captureRevocation(state: Stored): RevocationSnapshot | null {
    if (!state.config || !state.relayDevice) return null;
    try {
      if (access && access.expiresAt > Date.now() + 10_000) {
        return { config: state.config, deviceId: state.relayDevice.id, bearer: access.access };
      }
      if (state.credential?.kind === 'local') {
        return { config: state.config, deviceId: state.relayDevice.id, bearer: storedToken(state.credential) };
      }
      if (state.credential?.kind === 'refresh') {
        return { config: state.config, deviceId: state.relayDevice.id, refreshToken: storedToken(state.credential) };
      }
    } catch {
      // Ignore credential decryption failures during opt-out/logout cleanup.
    }
    return null;
  }

  async function revokeCaptured(snapshot: RevocationSnapshot | null) {
    if (!snapshot) return;
    try {
      let bearer = snapshot.bearer;
      if (!bearer && snapshot.refreshToken && snapshot.config.issuer) {
        const cleanupSignal = AbortSignal.timeout(4000);
        const discovery = await discover(snapshot.config, net.fetch, cleanupSignal);
        const updated = await exchangeTokens(discovery.token, new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: snapshot.config.clientId,
          refresh_token: snapshot.refreshToken,
        }), net.fetch, cleanupSignal);
        bearer = updated.access;
      }
      if (bearer) await removeRemoteDevice(snapshot.config, bearer, snapshot.deviceId);
    } catch {
      // The local opt-out also applies during a network outage.
    }
  }

  async function enrollRelay(config: ControlPlaneConfig, bearer: string, epoch: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const response = await send(config, bearer, { path: '/relay/devices', body: {} }, AbortSignal.timeout(responseTimeout));
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new HttpFailure(response.status);
    }
    const payload = record(await readJson(response));
    const id = relayDeviceId(payload.deviceId);
    try {
      const value = text(payload.deviceToken, 43);
      if (!/^[a-zA-Z0-9_-]{43}$/.test(value)) throw new Error('模型中继设备凭证无效。');
      const device = { id, encrypted: encrypt(value) };
      await persist(previous => {
        signal.throwIfAborted();
        if (!previous.relayEnabled) throw new Error('模型中继已关闭。');
        return { ...previous, relayDevice: device };
      }, epoch);
      return device;
    } catch (error) {
      await removeRemoteDevice(config, bearer, id).catch(() => undefined);
      throw error;
    }
  }

  function startRelay(expectedRevision: number) {
    if (relay || relayQuitting || expectedRevision !== revision) return;
    const controller = new AbortController();
    relay = controller;
    relayState = 'waiting';
    void runRelayLoop(async () => {
      const { state, epoch } = await currentState();
      if (epoch !== expectedRevision || !state.config || !state.relayEnabled) return;
      const bearer = await acquireToken(state, epoch);
      const config = state.config;
      if (!bearer || epoch !== revision || controller.signal.aborted) return;
      if (!await relayModel.available()) throw new Error('No active relay model profile');
      const device = state.relayDevice ?? await (async () => {
        try {
          return await enrollRelay(config, bearer, epoch, controller.signal);
        } catch (error) {
          if (error instanceof HttpFailure && error.status === 401) access = undefined;
          throw error;
        }
      })();
      if (epoch !== revision || controller.signal.aborted) return;
      const ticketReply = await send(config, bearer, { path: '/relay/session-ticket', body: {} },
        AbortSignal.any([controller.signal, AbortSignal.timeout(responseTimeout)]), device);
      if (ticketReply.status === 404) {
        await ticketReply.body?.cancel().catch(() => undefined);
        return { send: (path, body, signal) => send(config, bearer, { path, body }, signal, device) };
      }
      if (!ticketReply.ok) {
        await ticketReply.body?.cancel().catch(() => undefined);
        if (ticketReply.status === 401) {
          access = undefined;
        } else if (ticketReply.status === 403 && state.relayDevice && epoch === revision) {
          await persist(previous => (
            previous.relayDevice?.id === device.id ? { ...previous, relayDevice: undefined } : previous
          ), epoch).catch(() => undefined);
        }
        throw new HttpFailure(ticketReply.status);
      }
      const ticket = text(record(await readJson(ticketReply)).ticket, 76);
      if (!new RegExp('^' + device.id + '\\.[a-zA-Z0-9_-]{43}$').test(ticket)) {
        throw new Error('模型中继会话票据无效。');
      }
      return { connect: (signal, status) => relaySocket(config.apiUrl, ticket, relayModel.run, signal, status, relayMcp, relayModel) };
    }, relayModel.run, controller.signal, status => {
      if (relay === controller) relayState = status;
    });
  }

  function readRelayStatus(state: Stored): ModelRelayStatus {
    return {
      enabled: state.relayEnabled === true,
      state: state.relayEnabled ? (relayState === 'disabled' ? 'waiting' : relayState) : 'disabled',
    };
  }

  async function verify(config: ControlPlaneConfig, bearer: string): Promise<ControlPlaneSession> {
    const response = await send(config, bearer, { path: '/auth/session' });
    if (!response.ok) throw new HttpFailure(response.status);
    const payload = record(await readJson(response));
    const subject = text(payload.subject, 512);
    const roles = Array.isArray(payload.roles) ? payload.roles.slice(0, 32).map(role => text(role, 120)) : [];
    const displayName = typeof payload.displayName === 'string' ? text(payload.displayName, 100) : undefined;
    return { subject, roles, ...(displayName && { displayName }) };
  }

  function status(state: Stored, session: ControlPlaneSession | null): ControlPlaneStatus {
    return {
      config: state.config,
      session,
      loopbackDevelopment: Boolean(state.config && isLoopback(state.config.apiUrl) && !state.config.issuer),
    };
  }

  async function statusFromStore() {
    const { state, epoch } = await currentState();
    let session: ControlPlaneSession | null = null;
    try {
      const bearer = await acquireToken(state, epoch);
      if (bearer && state.config) session = await verify(state.config, bearer);
    } catch {
      // Preserve the saved endpoint if a temporary outage or an expired session prevents validation.
    }
    if (epoch !== revision) throw new Error('控制面配置已更改。');
    return status(state, session);
  }

  function handle(name: string, action: (event: IpcMainInvokeEvent, input: unknown) => unknown) {
    ipcMain.handle('podpond:control-plane:' + name, (event, input) => {
      if (!trusted(event)) throw new Error('此页面无法访问控制面。');
      return action(event, input);
    });
  }

  handle('status', statusFromStore);
  handle('relay-status', async () => {
    const { state } = await currentState();
    return readRelayStatus(state);
  });
  handle('relay-enable', async (_, enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('模型中继设置无效。');
    const { state, epoch } = await currentState();
    if (enabled && (!state.config || !await acquireToken(state, epoch))) {
      throw new Error('请先登录控制面。');
    }
    if (epoch !== revision) throw new Error('控制面配置已更改。');
    const revocation = !enabled ? captureRevocation(state) : null;
    if (!enabled) stopRelay();
    await persist(previous => ({ ...previous, relayEnabled: enabled ? true : undefined,
      relayDevice: enabled ? previous.relayDevice : undefined }), epoch);
    if (!enabled) void revokeCaptured(revocation);
    const next = await currentState();
    if (next.epoch === epoch && next.state.relayEnabled) startRelay(epoch);
    return readRelayStatus(next.state);
  });
  handle('configure', async (_, input) => {
    const config = input === null ? null : parseConfig(input);
    const { state, epoch } = await currentState();
    if (epoch !== revision) throw new Error('控制面配置已更改。');
    if (JSON.stringify(state.config) === JSON.stringify(config)) return statusFromStore();
    const revocation = captureRevocation(state);
    devOverride = null;
    storedPromise = undefined;
    const selectedRevision = invalidate();
    void revokeCaptured(revocation);
    const next = { config };
    await persist(next, selectedRevision);
    return status(next, null);
  });
  handle('login', async () => {
    const { state, epoch } = await currentState();
    const { config } = state;
    if (epoch !== revision) throw new Error('控制面配置已更改。');
    if (!config?.issuer) throw new Error('请先保存 OIDC 配置。');
    const revocation = captureRevocation(state);
    const ownRevision = invalidate();
    void revokeCaptured(revocation);
    const attempt = new AbortController();
    login = attempt;
    try {
      const tokens = await authorize(config, net.fetch, url => shell.openExternal(url), attempt.signal);
      const session = await verify(config, tokens.access);
      const next: Stored = {
        config,
        credential: tokens.refresh ? { kind: 'refresh', encrypted: encrypt(tokens.refresh) } : undefined,
      };
      await persist(next, ownRevision);
      if (ownRevision !== revision) throw new Error('OIDC 登录已取消。');
      access = tokens;
      return status(next, session);
    } finally { if (login === attempt) login = undefined; }
  });
  handle('login-local', async (_, input) => {
    const { state, epoch } = await currentState();
    const { config } = state;
    if (epoch !== revision) throw new Error('控制面配置已更改。');
    if (!config || !isLoopback(config.apiUrl) || config.issuer) throw new Error('本机开发凭证仅可用于回环控制面。');
    const bearer = token(input);
    const revocation = captureRevocation(state);
    const ownRevision = invalidate();
    void revokeCaptured(revocation);
    const session = await verify(config, bearer);
    const next: Stored = { config, credential: { kind: 'local', encrypted: encrypt(bearer) } };
    await persist(next, ownRevision);
    return status(next, session);
  });
  handle('logout', async () => {
    const { state, epoch } = await currentState();
    if (epoch !== revision) throw new Error('控制面配置已更改。');
    const revocation = captureRevocation(state);
    const next = { config: state.config };
    await persist(next, invalidate());
    void revokeCaptured(revocation);
    return status(next, null);
  });
  handle('request', async (_, input) => {
    const request = record(input);
    const spec = requestSpec(request.operation, request.input);
    const { state, epoch } = await currentState();
    const bearer = await acquireToken(state, epoch);
    if (!state.config || !bearer || epoch !== revision) throw new Error('请在设置中登录控制面。');
    const requestTimeout = request.operation === 'optimizePrompt' && spec.body && 'timeoutMs' in spec.body &&
      typeof (spec.body as { timeoutMs?: unknown }).timeoutMs === 'number'
      ? Math.min(185_000, Math.max(responseTimeout, (spec.body as { timeoutMs: number }).timeoutMs + 5_000))
      : undefined;
    const response = await send(state.config, bearer, spec, requestTimeout ? AbortSignal.timeout(requestTimeout) : undefined);
    if (!response.ok) {
      if (response.status === 401) access = undefined;
      if (request.operation === 'submitRouterTasks' && [409, 422, 503].includes(response.status)) {
        const detail = routerMessageError(await readJson(response).catch(() => undefined));
        if (epoch !== revision) throw new Error('控制面配置已更改。');
        if (detail) throw new Error(detail);
      }
      throw new HttpFailure(response.status);
    }
    const result = await readJson(response);
    if (epoch !== revision) throw new Error('控制面配置已更改。');
    return result;
  });

  handle('start-stream', (event, input) => {
    const request = record(input);
    const id = identifier(request.id);
    const options = streamOptions(request.options);
    const sender = event.sender;
    for (const stream of streams.values()) if (stream.senderId === sender.id) stream.stop();
    const controller = new AbortController();
    const channel = 'podpond:control-plane:stream:' + id;
    const scopeRevision = revision;
    const stop = () => controller.abort();
    streams.set(id, { stop, senderId: sender.id });
    sender.once('destroyed', stop);
    const emit = (value: ControlPlaneStreamMessage) => {
      if (!sender.isDestroyed() && !controller.signal.aborted) sender.send(channel, value);
    };
    const run = async () => {
      let cursor = options.afterId;
      let retriedAuth = false;
      const seenNotices = new Set<string>();
      for (;;) {
        if (controller.signal.aborted) return;
        emit({ type: 'status', status: 'connecting' });
        const link = new AbortController();
        let idle = setTimeout(() => link.abort(), responseTimeout);
        const signal = AbortSignal.any([link.signal, controller.signal]);
        try {
          const { state, epoch } = await currentState();
          if (epoch !== scopeRevision || controller.signal.aborted) return;
          const bearer = await acquireToken(state, epoch);
          if (!state.config || !bearer || scopeRevision !== revision) throw new HttpFailure(401);
          const query = new URLSearchParams();
          if (cursor) query.set('after', cursor);
          if (options.threadId) query.set('thread_id', options.threadId);
          const response = await send(state.config, bearer, { path: '/events/stream?' + query }, signal);
          if (!response.ok) throw new HttpFailure(response.status);
          if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) throw new Error('事件流格式无效。');
          retriedAuth = false;
          emit({ type: 'status', status: 'connected' });
          await streamEvents(response.body, event => {
            cursor = event.id;
            emit({ type: 'event', event });
            if (onAlertNotice && (event.type === 'approval.required' || (event.type === 'thread.updated' && event.payload.severity === 'critical' && event.payload.status === 'pending_approval'))) {
              const targetThreadId = event.type === 'approval.required' ? event.payload.threadId : event.payload.id;
              const noticeKey = event.type + ':' + targetThreadId;
              if (!seenNotices.has(noticeKey)) {
                if (seenNotices.size > 100) seenNotices.clear();
                seenNotices.add(noticeKey);
                onAlertNotice({
                  title: 'PodPond 高危操作待审批',
                  body: event.type === 'thread.updated'
                    ? `${event.payload.target} (${event.payload.alertName}) 等待人工审批确认`
                    : '有新的故障诊断方案需要人工审批确认。',
                });
              }
            }
          }, () => {
            clearTimeout(idle);
            idle = setTimeout(() => link.abort(), 50_000);
          });
        } catch (error) {
          if (error instanceof HttpFailure && (error.status === 409 || error.status === 410)) {
            emit({ type: 'resync' });
            emit({ type: 'status', status: 'disconnected' });
            return;
          }
          if (error instanceof OidcAuthError) {
            access = undefined;
            emit({ type: 'auth_expired' });
            emit({ type: 'status', status: 'disconnected' });
            return;
          }
          if (error instanceof HttpFailure && (error.status === 401 || error.status === 403)) {
            access = undefined;
            const { state } = await currentState();
            if (error.status === 401 && !retriedAuth && state.credential?.kind === 'refresh' && !controller.signal.aborted) {
              retriedAuth = true;
              continue;
            }
            emit({ type: 'auth_expired' });
            emit({ type: 'status', status: 'disconnected' });
            return;
          }
        } finally {
          clearTimeout(idle);
          link.abort();
        }
        if (!controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 1500));
      }
    };
    void run().catch(() => emit({ type: 'status', status: 'disconnected' })).finally(() => {
      sender.removeListener('destroyed', stop);
      if (streams.get(id)?.stop === stop) streams.delete(id);
    });
  });
  handle('stop-stream', (event, value) => {
    const stream = streams.get(identifier(value));
    if (stream?.senderId === event.sender.id) stream.stop();
  });
  app.once('before-quit', () => {
    relayQuitting = true;
    stopRelay();
  });
  void currentState().then(({ state, epoch }) => {
    if (state.relayEnabled && state.config) startRelay(epoch);
  }).catch(() => undefined);
}

function relayDeviceId(value: unknown) {
  const id = text(value, 32);
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('模型中继设备编号无效。');
  return id;
}

async function streamEvents(
  body: ReadableStream<Uint8Array>, onEvent: (event: ConsoleStreamEvent) => void, onChunk: () => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      onChunk();
      buffer += decoder.decode(chunk.value, { stream: true });
      let separator = /\r?\n\r?\n/.exec(buffer);
      while (separator) {
        const event = readEvent(buffer.slice(0, separator.index));
        buffer = buffer.slice(separator.index + separator[0].length);
        if (event) onEvent(event);
        separator = /\r?\n\r?\n/.exec(buffer);
      }
      if (buffer.length > maxPayloadBytes) throw new Error('事件帧超出大小限制。');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
