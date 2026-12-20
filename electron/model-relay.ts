import { setTimeout as sleep } from 'node:timers/promises';
import { getCACertificates } from 'node:tls';
import WebSocket from 'ws';
import { identifier, isLoopback, record } from './control-plane-protocol';
import { maxRelayJsonBytes, parseRelayClaim, readRelayJson, type RelayRequest } from './model-relay-protocol';
import type { McpToolInfo, McpToolResult, ModelRelayState } from '../src/types/controlPlane';
import type { RelayModelOption } from '../src/types/domain';
import type { PromptOptimizeInput, PromptOptimizeResult } from '../src/types/model';

export type RelayCatalog = { activeModel: string; models: RelayModelOption[] };
export type RunRelayModel = (request: RelayRequest, signal: AbortSignal) => Promise<unknown>;
export type RelayModel = {
  available: () => Promise<boolean>;
  run: RunRelayModel;
  getCatalog?: () => Promise<RelayCatalog>;
  setActiveModel?: (model: string) => Promise<RelayCatalog>;
  subscribeCatalog?: (listener: () => void) => () => void;
  optimizePrompt?: (
    input: PromptOptimizeInput,
    signal: AbortSignal,
    onDelta?: (delta: string, accumulated: string) => void,
  ) => Promise<PromptOptimizeResult>;
};
export type RelayMcpAdapter = {
  listTools: () => Promise<McpToolInfo[]>;
  callTool: (serverId: string, toolName: string, args: Record<string, unknown>) => Promise<McpToolResult>;
  subscribe?: (listener: (tools: McpToolInfo[]) => void) => () => void;
};
type Send = (path: string, body: object, signal: AbortSignal) => Promise<Response>;
type Connect = (signal: AbortSignal, status: (state: ModelRelayState) => void) => Promise<void>;
type RelaySession = { send: Send } | { connect: Connect };
type RelayResult = { response: unknown } | { error: 'provider_unavailable' };
const socketProtocol = 'podpond-relay-v1';
const maxCompletionBytes = 64 * 1024;
const maxBufferedDeltaBytes = 256 * 1024;
let privateTrust: string[] | undefined;

function fitOptimizeResultToFrame(id: string, result: PromptOptimizeResult): PromptOptimizeResult | null {
  const makeFrame = (candidate: PromptOptimizeResult) => JSON.stringify({
    type: 'optimize_prompt_result',
    id,
    ok: true,
    result: candidate,
  });
  if (Buffer.byteLength(makeFrame(result), 'utf8') <= maxCompletionBytes) return result;
  let lo = 0;
  let hi = result.text.length;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = { ...result, text: result.text.slice(0, mid) };
    if (Buffer.byteLength(makeFrame(candidate), 'utf8') <= maxCompletionBytes) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best <= 0) return null;
  let cut = best;
  if (cut > 0 && cut < result.text.length) {
    const code = result.text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }
  return { ...result, text: result.text.slice(0, cut) };
}

async function relayResult(raw: Record<string, unknown>, runModel: RunRelayModel, signal: AbortSignal,
  onBusy: () => void): Promise<RelayResult> {
  try {
    const claim = parseRelayClaim(raw);
    signal.throwIfAborted();
    onBusy();
    const response = await runModel(claim.request, AbortSignal.any([signal, AbortSignal.timeout(48_000)]));
    return { response };
  } catch (err) {
    console.warn('[model-relay] job failed:', err instanceof Error ? err.message : String(err));
    return { error: 'provider_unavailable' };
  }
}

export async function relayJob(send: Send, runModel: RunRelayModel, signal: AbortSignal, onBusy: () => void) {
  const claimResponse = await send('/relay/claim', {}, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
  if (claimResponse.status === 204) return 'idle';
  if (!claimResponse.ok) {
    await claimResponse.body?.cancel().catch(() => undefined);
    throw new Error('Control plane rejected relay claim');
  }
  const raw = record(await readRelayJson(claimResponse));
  const id = identifier(raw.id);
  const leaseToken = identifier(raw.leaseToken);
  const result = await relayResult(raw, runModel, signal, onBusy);
  signal.throwIfAborted();
  const complete = await send('/relay/' + id + '/complete', { leaseToken, ...result },
    AbortSignal.any([signal, AbortSignal.timeout(5000)]));
  await complete.body?.cancel().catch(() => undefined);
  if (!complete.ok) throw new Error('Control plane rejected relay result');
  return 'error' in result ? 'provider-failed' : 'completed';
}

export async function relaySocket(apiUrl: string, ticket: string, runModel: RunRelayModel, signal: AbortSignal,
  status: (state: ModelRelayState) => void, mcp?: RelayMcpAdapter,
  modelSync?: Pick<RelayModel, 'getCatalog' | 'setActiveModel' | 'subscribeCatalog' | 'optimizePrompt'>) {
  signal.throwIfAborted();
  const url = new URL(apiUrl + '/relay/session');
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:' && isLoopback(apiUrl)) url.protocol = 'ws:';
  else throw new Error('Model relay requires HTTPS');

  if (url.protocol === 'wss:' && !privateTrust) {
    privateTrust = [...new Set([...getCACertificates('default'), ...getCACertificates('system')])];
  }
  const socket = new WebSocket(url, socketProtocol, {
    ca: privateTrust, followRedirects: false, handshakeTimeout: 8000, maxPayload: maxRelayJsonBytes,
    perMessageDeflate: false, allowSynchronousEvents: false,
  });
  const closed = new AbortController();
  const active = AbortSignal.any([closed.signal, signal]);
  const waiters: Array<(message: unknown) => void> = [];
  const queue: unknown[] = [];
  const pendingAcks = new Map<string, { resolve: () => void; reject: (err: Error) => void }>();
  const runningTasks = new Set<Promise<void>>();
  const inFlightJobIds = new Set<string>();
  const runningMcpCalls = new Set<Promise<void>>();
  const runningOptimizes = new Set<Promise<void>>();
  const runningBackground = new Set<Promise<void>>();
  let unsubscribeMcp: (() => void) | undefined;
  let unsubscribeCatalog: (() => void) | undefined;
  let lastCatalogSignature = '';
  let inFlightCount = 0;
  let hasReadyError = false;
  let cleanClose = false;
  const terminate = () => socket.terminate();
  function sendFrame(payload: unknown) {
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized) > maxCompletionBytes || active.aborted) return false;
    socket.send(serialized, err => {
      if (err) closed.abort();
    });
    return true;
  }
  socket.once('error', () => closed.abort());
  socket.once('close', code => {
    cleanClose = code === 1000;
    closed.abort();
    for (const pending of pendingAcks.values()) pending.reject(new Error('Desktop relay socket closed'));
    pendingAcks.clear();
  });
  active.addEventListener('abort', terminate, { once: true });
  socket.on('open', () => socket.send(JSON.stringify({ type: 'authenticate', ticket }), err => {
    if (err) closed.abort();
  }));
  socket.on('message', (data, binary) => {
    try {
      if (binary || queue.length >= 16) throw new Error('Invalid relay message');
      const message = record(JSON.parse(data.toString()));
      if (message.type === 'accepted' && typeof message.id === 'string') {
        const waiter = pendingAcks.get(message.id);
        if (!waiter) throw new Error('Unexpected relay acknowledgement');
        pendingAcks.delete(message.id);
        waiter.resolve();
        return;
      }
      const waiter = waiters.shift();
      if (waiter) waiter(message);
      else queue.push(message);
    } catch {
      closed.abort();
    }
  });

  function read(timeout?: number): Promise<unknown> {
    active.throwIfAborted();
    if (queue.length) return Promise.resolve(queue.shift());
    const reading = timeout ? AbortSignal.any([active, AbortSignal.timeout(timeout)]) : active;
    return new Promise((resolve, reject) => {
      const cancel = () => reject(new Error('Desktop relay socket closed'));
      reading.addEventListener('abort', cancel, { once: true });
      waiters.push(message => {
        reading.removeEventListener('abort', cancel);
        resolve(message);
      });
    });
  }

  function updateWorkingStatus() {
    if (inFlightCount > 0) status('working');
    else status(hasReadyError ? 'unavailable' : 'ready');
  }

  function sanitizeTools(tools: McpToolInfo[]) {
    return tools.slice(0, 32).map(tool => ({
      serverId: tool.serverId,
      serverName: tool.serverName,
      name: tool.name,
      description: tool.description,
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
    }));
  }

  function dispatchMcpCall(raw: Record<string, unknown>) {
    const id = identifier(raw.id);
    if (runningMcpCalls.size >= 4) {
      sendFrame({ type: 'mcp_result', id, ok: false, error: 'MCP concurrency limit reached' });
      return;
    }
    const task = Promise.resolve().then(async () => {
      try {
        if (!mcp) {
          sendFrame({ type: 'mcp_result', id, ok: false, error: 'MCP bridge unavailable' });
          return;
        }
        const serverId = typeof raw.serverId === 'string' ? raw.serverId : '';
        const toolName = typeof raw.toolName === 'string' ? raw.toolName : '';
        const rawArgs = raw.arguments;
        const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
        if (!serverId || !toolName) {
          sendFrame({ type: 'mcp_result', id, ok: false, error: 'Invalid MCP tool call arguments' });
          return;
        }
        const result = await mcp.callTool(serverId, toolName, args);
        if (!active.aborted) {
          const sent = sendFrame({ type: 'mcp_result', id, ok: true, result });
          if (!sent) {
            sendFrame({ type: 'mcp_result', id, ok: false, error: 'MCP response exceeded size limit' });
          }
        }
      } catch (err) {
        if (!active.aborted) {
          sendFrame({
            type: 'mcp_result',
            id,
            ok: false,
            error: err instanceof Error ? err.message.slice(0, 400) : 'MCP call failed',
          });
        }
      } finally {
        runningMcpCalls.delete(task);
      }
    });
    runningMcpCalls.add(task);
  }

  function dispatchOptimizePrompt(raw: Record<string, unknown>) {
    const id = identifier(raw.id);
    if (runningOptimizes.size >= 3) {
      sendFrame({ type: 'optimize_prompt_result', id, ok: false, error: 'Prompt optimizer concurrency limit reached' });
      return;
    }
    const task = Promise.resolve().then(async () => {
      try {
        if (!modelSync?.optimizePrompt) {
          sendFrame({ type: 'optimize_prompt_result', id, ok: false, error: 'Prompt optimizer unavailable on desktop relay' });
          return;
        }
        const payload = record(raw.payload);
        const systemPrompt = typeof payload.systemPrompt === 'string' ? payload.systemPrompt : '';
        const userInput = typeof payload.userInput === 'string' ? payload.userInput : '';
        const effortRaw = payload.reasoningEffort;
        const reasoningEffort = effortRaw === 'off' || effortRaw === 'inherit' || effortRaw === 'low' || effortRaw === 'high' || effortRaw === 'max'
          ? effortRaw
          : 'off';
        const input: PromptOptimizeInput = {
          systemPrompt,
          userInput,
          ...(typeof payload.model === 'string' && payload.model.trim() ? { model: payload.model.trim() } : {}),
          reasoningEffort,
          ...(typeof payload.maxOutputTokens === 'number' ? { maxOutputTokens: payload.maxOutputTokens } : {}),
          ...(typeof payload.timeoutMs === 'number' ? { timeoutMs: payload.timeoutMs } : {}),
          ...(payload.stream === true ? { stream: true } : {}),
        };
        const streamDeltas = payload.stream === true;
        const result = await modelSync.optimizePrompt(
          input,
          AbortSignal.any([active, AbortSignal.timeout(120_000)]),
          streamDeltas
            ? delta => {
                if (!active.aborted && delta && socket.bufferedAmount < maxBufferedDeltaBytes) {
                  sendFrame({ type: 'optimize_prompt_delta', id, delta });
                }
              }
            : undefined,
        );
        if (!active.aborted) {
          const fitted = fitOptimizeResultToFrame(id, result);
          const sent = fitted ? sendFrame({ type: 'optimize_prompt_result', id, ok: true, result: fitted }) : false;
          if (!sent) {
            sendFrame({ type: 'optimize_prompt_result', id, ok: false, error: 'Optimized prompt exceeded size limit' });
          }
        }
      } catch (err) {
        if (!active.aborted) {
          sendFrame({
            type: 'optimize_prompt_result',
            id,
            ok: false,
            error: err instanceof Error ? err.message.slice(0, 400) : 'Prompt optimization failed',
          });
        }
      } finally {
        runningOptimizes.delete(task);
      }
    });
    runningOptimizes.add(task);
  }

  function dispatchJob(rawJob: Record<string, unknown>) {
    const id = identifier(rawJob.id);
    const leaseToken = identifier(rawJob.leaseToken);
    if (inFlightJobIds.has(id) || pendingAcks.has(id) || runningTasks.size >= 6) {
      throw new Error('Duplicate or excess relay job');
    }
    inFlightJobIds.add(id);
    let entered = false;
    const task = Promise.resolve().then(async () => {
      try {
        const result = await relayResult(rawJob, runModel, active, () => {
          entered = true;
          inFlightCount += 1;
          updateWorkingStatus();
        });
        active.throwIfAborted();
        const ackPromise = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            if (pendingAcks.delete(id)) reject(new Error('Model relay acknowledgement timed out'));
          }, 8000);
          pendingAcks.set(id, {
            resolve: () => { clearTimeout(timer); resolve(); },
            reject: err => { clearTimeout(timer); reject(err); },
          });
        });
        const complete = { type: 'complete', id, leaseToken };
        const payload = JSON.stringify({ ...complete, ...result });
        const tooLarge = Buffer.byteLength(payload) > maxCompletionBytes;
        socket.send(tooLarge ? JSON.stringify({ ...complete, error: 'provider_unavailable' }) : payload, err => {
          if (err) closed.abort();
        });
        await ackPromise;
        hasReadyError = tooLarge || 'error' in result;
      } catch {
        closed.abort();
      } finally {
        inFlightJobIds.delete(id);
        if (entered) inFlightCount = Math.max(0, inFlightCount - 1);
        runningTasks.delete(task);
        if (!active.aborted) updateWorkingStatus();
      }
    });
    runningTasks.add(task);
  }

  function trackBackground(work: () => Promise<void>) {
    const task = Promise.resolve().then(work).catch(() => undefined).finally(() => {
      runningBackground.delete(task);
    });
    runningBackground.add(task);
  }

  function sendCatalogIfChanged(catalog: RelayCatalog) {
    if (active.aborted) return;
    const payload = { type: 'model_catalog', activeModel: catalog.activeModel, models: catalog.models.slice(0, 64) };
    const signature = JSON.stringify(payload);
    if (signature === lastCatalogSignature) return;
    lastCatalogSignature = signature;
    sendFrame(payload);
  }

  try {
    if (record(await read(12_000)).type !== 'ready') throw new Error('Model relay authentication rejected');
    status('ready');
    if (mcp) {
      unsubscribeMcp = mcp.subscribe?.(tools => {
        if (!active.aborted) sendFrame({ type: 'mcp_tools', tools: sanitizeTools(tools) });
      });
      trackBackground(async () => {
        const initialTools = await mcp.listTools().catch(() => []);
        if (!active.aborted) sendFrame({ type: 'mcp_tools', tools: sanitizeTools(initialTools) });
      });
    }
    const pushCatalog = async () => {
      if (!modelSync?.getCatalog || active.aborted) return;
      const catalog = await modelSync.getCatalog().catch(() => null);
      if (catalog && !active.aborted) sendCatalogIfChanged(catalog);
    };
    if (modelSync?.getCatalog) {
      unsubscribeCatalog = modelSync.subscribeCatalog?.(() => { trackBackground(pushCatalog); });
      trackBackground(pushCatalog);
    }
    while (!active.aborted) {
      const message = record(await read());
      if (message.type === 'mcp_tools_ack' || message.type === 'model_catalog_ack') continue;
      if (message.type === 'set_active_model' && typeof message.model === 'string') {
        const nextModel = message.model.trim();
        if (nextModel && modelSync?.setActiveModel) {
          trackBackground(async () => {
            const updated = await modelSync.setActiveModel!(nextModel).catch(() => null);
            if (updated && !active.aborted) sendCatalogIfChanged(updated);
          });
        }
        continue;
      }
      if (message.type === 'mcp_call') {
        dispatchMcpCall(message);
        continue;
      }
      if (message.type === 'optimize_prompt') {
        dispatchOptimizePrompt(message);
        continue;
      }
      if (message.type !== 'job') throw new Error('Model relay expected a job');
      dispatchJob(record(message.job));
    }
  } catch (error) {
    if (!signal.aborted && !cleanClose) throw error;
  } finally {
    unsubscribeMcp?.();
    unsubscribeCatalog?.();
    active.removeEventListener('abort', terminate);
    terminate();
    await Promise.allSettled([...runningTasks, ...runningMcpCalls, ...runningOptimizes, ...runningBackground]);
  }
}

export async function runRelayLoop(
  openSession: () => Promise<RelaySession | undefined>,
  runModel: RunRelayModel,
  signal: AbortSignal,
  status: (state: ModelRelayState) => void,
) {
  while (!signal.aborted) {
    let delay = 2000;
    try {
      const session = await openSession();
      signal.throwIfAborted();
      if (!session) {
        status('waiting');
      } else if ('connect' in session) {
        await session.connect(signal, status);
        delay = 500;
      } else {
        const result = await relayJob(session.send, runModel, signal, () => status('working'));
        status(result === 'provider-failed' ? 'unavailable' : 'ready');
        delay = result === 'provider-failed' ? 5000 : result === 'completed' ? 500 : delay;
      }
    } catch {
      if (signal.aborted) return;
      status('unavailable');
      delay = 5000;
    }
    await sleep(delay, undefined, { signal }).catch(() => undefined);
  }
}
