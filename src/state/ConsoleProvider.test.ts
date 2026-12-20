// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizationPolicy, ConsoleSnapshot } from '../types/domain';
import type { StreamOptions } from '../types/stream';
import type { SuperAIOpsApi } from '../services/apiClient';
import { initialSnapshot } from '../services/mockData';
import { useConsole } from './ConsoleContext';

const createRuntimeMock = vi.fn();

vi.mock('../services/clientRuntime', () => ({
  createConsoleRuntime: (...args: unknown[]) => createRuntimeMock(...args),
}));

import { ConsoleProvider } from './ConsoleProvider';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('ConsoleProvider SSE lifecycle and policy actions', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    createRuntimeMock.mockReset();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('prevents concurrent connect() races from leaking orphaned SSE subscriptions', async () => {
    const snap1 = deferred<ConsoleSnapshot>();
    const snap2 = deferred<ConsoleSnapshot>();
    const snap3 = deferred<ConsoleSnapshot>();
    const unsubs: Array<ReturnType<typeof vi.fn>> = [];
    const streamCallbacks: StreamOptions[] = [];

    const api: Partial<SuperAIOpsApi> = {
      getConsoleSnapshot: vi.fn()
        .mockReturnValueOnce(snap1.promise)
        .mockReturnValueOnce(snap2.promise)
        .mockReturnValueOnce(snap3.promise),
      subscribeStream: vi.fn((options: StreamOptions) => {
        streamCallbacks.push(options);
        const unsub = vi.fn();
        unsubs.push(unsub);
        return unsub;
      }),
    };
    createRuntimeMock.mockReturnValue({ api, mock: null });

    await act(async () => {
      root.render(createElement(ConsoleProvider, null, createElement('div')));
    });

    // Resolve first snapshot -> subscribes stream #0
    await act(async () => {
      snap1.resolve({ ...structuredClone(initialSnapshot), cursor: '10' });
      await Promise.resolve();
    });
    expect(unsubs).toHaveLength(1);

    // Trigger disconnected (schedules 3s retry) AND then immediate onResync (starts connect #2)
    await act(async () => {
      streamCallbacks[0].onStatus?.('disconnected');
      streamCallbacks[0].onResync?.();
      await Promise.resolve();
    });
    // Old subscription #0 must be closed immediately
    expect(unsubs[0]).toHaveBeenCalledTimes(1);

    // Advance 3s while connect #2's snapshot is still pending -> stale retry must NOT start connect #3
    await act(async () => {
      vi.advanceTimersByTime(3500);
      await Promise.resolve();
    });
    expect(api.getConsoleSnapshot).toHaveBeenCalledTimes(2);

    // Resolve connect #2
    await act(async () => {
      snap2.resolve({ ...structuredClone(initialSnapshot), cursor: '11' });
      await Promise.resolve();
    });
    expect(unsubs).toHaveLength(2);
    expect(unsubs[1]).not.toHaveBeenCalled();

    // Unmount closes active subscription
    await act(async () => {
      root.unmount();
    });
    expect(unsubs[1]).toHaveBeenCalledTimes(1);
    root = createRoot(container);
  });

  it('ignores out-of-order stale snapshot completion when a newer connect() already won', async () => {
    const snap1 = deferred<ConsoleSnapshot>();
    const snap2 = deferred<ConsoleSnapshot>();
    const snap3 = deferred<ConsoleSnapshot>();
    const unsubs: Array<ReturnType<typeof vi.fn>> = [];
    const callbacks: StreamOptions[] = [];

    const api: Partial<SuperAIOpsApi> = {
      getConsoleSnapshot: vi.fn()
        .mockReturnValueOnce(snap1.promise)
        .mockReturnValueOnce(snap2.promise)
        .mockReturnValueOnce(snap3.promise),
      subscribeStream: vi.fn((options: StreamOptions) => {
        callbacks.push(options);
        const unsub = vi.fn();
        unsubs.push(unsub);
        return unsub;
      }),
    };
    createRuntimeMock.mockReturnValue({ api, mock: null });

    await act(async () => {
      root.render(createElement(ConsoleProvider, null, createElement('div')));
    });

    await act(async () => {
      snap1.resolve({ ...structuredClone(initialSnapshot), cursor: '1' });
      await Promise.resolve();
    });
    expect(unsubs).toHaveLength(1);

    // Start connect #2 via onResync, then suppose another resync starts connect #3 before #2 resolves
    await act(async () => {
      callbacks[0].onResync?.();
      await Promise.resolve();
    });
    // Now snap2 is pending (gen=2). Old callback #0 firing again must be ignored because gen != 1
    await act(async () => {
      callbacks[0].onResync?.();
      await Promise.resolve();
    });
    expect(api.getConsoleSnapshot).toHaveBeenCalledTimes(2);

    await act(async () => {
      snap2.resolve({ ...structuredClone(initialSnapshot), cursor: '2' });
      await Promise.resolve();
    });
    expect(unsubs).toHaveLength(2);
  });

  it('stops reconnecting on auth expiry even without desktop bridge', async () => {
    const unsub = vi.fn();
    let streamOpts!: StreamOptions;
    let latestConnection = '';

    const api: Partial<SuperAIOpsApi> = {
      getConsoleSnapshot: vi.fn().mockResolvedValue({ ...structuredClone(initialSnapshot), cursor: '5' }),
      subscribeStream: vi.fn((options: StreamOptions) => {
        streamOpts = options;
        return unsub;
      }),
    };
    createRuntimeMock.mockReturnValue({ api, mock: null });

    function Probe() {
      const ctx = useConsole();
      latestConnection = ctx.connection;
      return null;
    }

    await act(async () => {
      root.render(createElement(ConsoleProvider, null, createElement(Probe)));
      await Promise.resolve();
    });

    await act(async () => {
      streamOpts.onAuthExpired?.();
      await Promise.resolve();
    });

    expect(unsub).toHaveBeenCalledTimes(1);
    expect(latestConnection).toBe('disconnected');

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    // Must not keep reconnecting every 3s
    expect(api.getConsoleSnapshot).toHaveBeenCalledTimes(1);
  });

  it('updates authorizationPolicy via dedicated action without corrupting snapshot.cursor', async () => {
    let ctxRef!: ReturnType<typeof useConsole>;
    const savedPolicy: AuthorizationPolicy = { mode: 'timeout_auto', timeoutSeconds: 90 };

    const api: Partial<SuperAIOpsApi> = {
      getConsoleSnapshot: vi.fn().mockResolvedValue({ ...structuredClone(initialSnapshot), cursor: '42' }),
      subscribeStream: vi.fn(() => () => undefined),
      setAuthorizationPolicy: vi.fn().mockResolvedValue(savedPolicy),
    };
    createRuntimeMock.mockReturnValue({ api, mock: null });

    function Probe() {
      ctxRef = useConsole();
      return null;
    }

    await act(async () => {
      root.render(createElement(ConsoleProvider, null, createElement(Probe)));
      await Promise.resolve();
    });

    expect(ctxRef.state.snapshot.cursor).toBe('42');
    await act(async () => {
      await ctxRef.setAuthorizationPolicy?.(savedPolicy);
    });

    expect(ctxRef.state.snapshot.authorizationPolicy).toEqual(savedPolicy);
    expect(ctxRef.state.snapshot.cursor).toBe('42');
  });
});
