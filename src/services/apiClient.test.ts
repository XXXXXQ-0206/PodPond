// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ControlPlaneBridge } from '../types/controlPlane';
import { RestApiClient } from './apiClient';
import { ElectronApiClient } from './electronApiClient';

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = FakeEventSource.CONNECTING;
  closed = false;
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
}

describe('RestApiClient & ElectronApiClient contracts', () => {
  afterEach(() => {
    FakeEventSource.instances = [];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('implements proposeScale and proposeRemediation against backend REST routes', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ proposalId: 'proposal-scale-1', status: 'pending' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ proposalId: 'proposal-rem-1', status: 'pending' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new RestApiClient('/api/v1');
    const scaleRes = await client.proposeScale('T-104', 3);
    expect(scaleRes).toMatchObject({ proposalId: 'proposal-scale-1' });
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/v1/threads/T-104/scale-proposals', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ replicas: 3 }),
    }));

    const remRes = await client.proposeRemediation('T-104', { kind: 'increase_memory_limit', memoryMiB: 768 });
    expect(remRes).toMatchObject({ proposalId: 'proposal-rem-1' });
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/v1/threads/T-104/remediation-proposals', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ kind: 'increase_memory_limit', memoryMiB: 768 }),
    }));
  });

  it('returns previousUnavailable from getPodLogs and cancelled from cancelThread', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ lines: [], previous: true, previousUnavailable: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ cancelled: true, threadId: 'T-200' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    const client = new RestApiClient('/api/v1');
    const logs = await client.getPodLogs('order-api-1', { previous: true });
    expect(logs.previousUnavailable).toBe(true);
    const cancelled = await client.cancelThread('T-200');
    expect(cancelled).toEqual({ cancelled: true, threadId: 'T-200' });
  });

  it('releases and cancels ReadableStreamDefaultReader when RestApiClient.optimizePrompt fails mid-stream', async () => {
    const encoder = new TextEncoder();
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const releaseLockSpy = vi.fn();
    let reads = 0;
    const reader = {
      read: vi.fn(async () => {
        reads += 1;
        if (reads === 1) {
          return { done: false, value: encoder.encode('data: {"type":"error","error":"upstream boom"}\n\n') };
        }
        return { done: true, value: undefined };
      }),
      cancel: cancelSpy,
      releaseLock: releaseLockSpy,
    };
    const fakeResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: { getReader: () => reader },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse));

    const client = new RestApiClient('/api/v1');
    await expect(
      client.optimizePrompt({ systemPrompt: 'sys', userInput: 'hi' }, undefined, () => undefined),
    ).rejects.toThrow('upstream boom');

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(releaseLockSpy).toHaveBeenCalledTimes(1);
  });

  it('closes EventSource on JSON parse error and invokes onAuthExpired on 401/403 in RestApiClient.subscribeStream', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onStatus = vi.fn();
    const onAuthExpired = vi.fn();
    const client = new RestApiClient('/api/v1');

    const unsub1 = client.subscribeStream({ onStatus }, vi.fn());
    const source1 = FakeEventSource.instances[0];
    source1.onmessage?.(new MessageEvent('message', { data: '{invalid-json' }));
    expect(source1.closed).toBe(true);
    expect(onStatus).toHaveBeenCalledWith('disconnected');
    unsub1();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 401 })));
    const onStatus2 = vi.fn();
    const unsub2 = client.subscribeStream({ onStatus: onStatus2, onAuthExpired }, vi.fn());
    const source2 = FakeEventSource.instances[1];
    source2.readyState = FakeEventSource.CLOSED;
    source2.onerror?.(new Event('error'));
    await vi.waitFor(() => {
      expect(onAuthExpired).toHaveBeenCalledTimes(1);
    });
    expect(onStatus2).not.toHaveBeenCalledWith('disconnected');
    unsub2();

    // Unsubscribing while an EventSource.CLOSED status probe is in flight must abort the probe and silence callbacks
    let capturedProbeSignal: AbortSignal | undefined;
    let resolveProbe!: (res: Response) => void;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      capturedProbeSignal = init?.signal as AbortSignal | undefined;
      return new Promise<Response>(resolve => { resolveProbe = resolve; });
    }));
    const onStatus3 = vi.fn();
    const onAuthExpired3 = vi.fn();
    const unsub3 = client.subscribeStream({ onStatus: onStatus3, onAuthExpired: onAuthExpired3 }, vi.fn());
    const source3 = FakeEventSource.instances[2];
    source3.readyState = FakeEventSource.CLOSED;
    source3.onerror?.(new Event('error'));
    expect(capturedProbeSignal?.aborted).toBe(false);
    unsub3();
    expect(capturedProbeSignal?.aborted).toBe(true);
    resolveProbe(new Response('', { status: 401 }));
    await Promise.resolve();
    await Promise.resolve();
    expect(onAuthExpired3).not.toHaveBeenCalled();
    expect(onStatus3).not.toHaveBeenCalledWith('disconnected');
  });

  it('respects AbortSignal and invokes onDelta in ElectronApiClient.optimizePrompt', async () => {
    const requestMock = vi.fn<ControlPlaneBridge['request']>();
    const bridge = {
      request: requestMock,
    } as unknown as ControlPlaneBridge;
    const client = new ElectronApiClient(bridge);

    // Pre-aborted signal rejects without invoking IPC
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      client.optimizePrompt({ systemPrompt: 's', userInput: 'u' }, preAborted.signal, vi.fn()),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(requestMock).not.toHaveBeenCalled();

    // Aborted while pending rejects with AbortError and suppresses onDelta
    let resolvePending!: (val: unknown) => void;
    requestMock.mockImplementationOnce(() => new Promise(res => { resolvePending = res; }));
    const controller = new AbortController();
    const onDeltaAborted = vi.fn();
    const pendingPromise = client.optimizePrompt({ systemPrompt: 's', userInput: 'u' }, controller.signal, onDeltaAborted);
    controller.abort();
    await expect(pendingPromise).rejects.toMatchObject({ name: 'AbortError' });
    resolvePending({ text: 'late result', model: 'm', latencyMs: 10 });
    await Promise.resolve();
    expect(onDeltaAborted).not.toHaveBeenCalled();

    // Normal completion invokes onDelta safely
    requestMock.mockResolvedValueOnce({ text: 'optimized prompt', model: 'm', latencyMs: 12 });
    const onDelta = vi.fn();
    const result = await client.optimizePrompt({ systemPrompt: 's', userInput: 'u' }, undefined, onDelta);
    expect(result.text).toBe('optimized prompt');
    expect(onDelta).toHaveBeenCalledWith('optimized prompt', 'optimized prompt');
  });
});
