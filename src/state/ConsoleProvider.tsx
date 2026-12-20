import { useEffect, useLayoutEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import { createConsoleRuntime } from '../services/clientRuntime';
import { ElectronApiClient } from '../services/electronApiClient';
import type { AuthorizationPolicy, ConsoleAvailability, ConsoleSnapshot } from '../types/domain';
import type { ControlPlaneStatus } from '../types/controlPlane';
import { consoleReducer, createInitialState } from './consoleReducer';
import { ConsoleContext, type ConnectionState, type PageName, type SettingsGroupId } from './ConsoleContext';

const emptySnapshot: ConsoleSnapshot = {
  authorizationPolicy: { mode: 'manual', timeoutSeconds: 60 },
  threads: [], pods: [], events: [], auditLogs: [], watchdogLogs: [],
  suppressedAlerts: [], rawAlertCount: 0, suppressedCount: 0,
};

export function ConsoleProvider({ children }: { children: ReactNode }) {
  const bridge = (window.podpondDesktop ?? window.superAiopsDesktop)?.controlPlane;
  const [fallback] = useState(() => bridge ? createConsoleRuntime('') : createConsoleRuntime());
  const [controlPlane, setControlPlane] = useState<ControlPlaneStatus>();
  const [controlPlaneError, setControlPlaneError] = useState(false);
  const [desktopApi] = useState(() => bridge && new ElectronApiClient(bridge));
  const runtime = useMemo(() => controlPlane?.config && desktopApi ? { api: desktopApi, mock: null } : fallback, [controlPlane?.config, desktopApi, fallback]);
  const [page, setPage] = useState<PageName>('agent');
  const [settingsGroup, setSettingsGroup] = useState<SettingsGroupId>('models');
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [availability, setAvailability] = useState<ConsoleAvailability>();
  const [state, dispatch] = useReducer(consoleReducer, emptySnapshot, createInitialState);
  const { api, mock } = runtime;
  const loading = Boolean(bridge && !controlPlane && !controlPlaneError);
  const blocked = Boolean(bridge && (!controlPlane || (controlPlane.config && !controlPlane.session)));

  useEffect(() => {
    if (!bridge) return;
    let disposed = false;
    void bridge.getStatus().then(value => { if (!disposed) setControlPlane(value); }, () => {
      if (!disposed) setControlPlaneError(true);
    });
    return () => { disposed = true; };
  }, [bridge]);

  useLayoutEffect(() => {
    dispatch({ type: 'snapshot.replace', snapshot: emptySnapshot });
    setAvailability(undefined);
    setConnection(loading || !blocked ? 'connecting' : 'disconnected');
  }, [runtime, loading, blocked, controlPlane?.session?.subject]);

  useEffect(() => {
    if (loading || blocked) return;
    let disposed = false;
    let generation = 0;
    let unsubscribe: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const cleanupConnection = () => {
      clearTimeout(retry);
      retry = undefined;
      const currentUnsub = unsubscribe;
      unsubscribe = undefined;
      currentUnsub?.();
    };

    const scheduleRetry = (gen: number) => {
      clearTimeout(retry);
      retry = setTimeout(() => {
        if (disposed || gen !== generation) return;
        void connect();
      }, 3000);
    };

    async function connect() {
      if (disposed) return;
      const currentGen = ++generation;
      cleanupConnection();
      setConnection('connecting');
      try {
        const snapshot = await api.getConsoleSnapshot();
        if (disposed || currentGen !== generation) return;
        dispatch({ type: 'snapshot.replace', snapshot });
        const nextUnsub = api.subscribeStream({
          afterId: snapshot.cursor,
          onStatus: status => {
            if (disposed || currentGen !== generation) return;
            setConnection(status);
            if (status === 'disconnected' && !mock) {
              scheduleRetry(currentGen);
            }
          },
          onResync: () => {
            if (disposed || currentGen !== generation) return;
            void connect();
          },
          onAuthExpired: () => {
            if (disposed || currentGen !== generation) return;
            generation += 1;
            cleanupConnection();
            setConnection('disconnected');
            if (bridge) {
              void bridge.getStatus().then(value => { if (!disposed) setControlPlane(value); }).catch(() => undefined);
            }
          },
        },
          event => {
            if (disposed || currentGen !== generation) return;
            dispatch({ type: 'stream.event', event });
          });
        if (disposed || currentGen !== generation) {
          nextUnsub();
          return;
        }
        unsubscribe = nextUnsub;
      } catch (error) {
        if (disposed || currentGen !== generation) return;
        cleanupConnection();
        setConnection('disconnected');
        const status = (error as { status?: number } | null)?.status;
        if (status === 401 || status === 403) {
          if (bridge) {
            void bridge.getStatus().then(value => { if (!disposed) setControlPlane(value); }).catch(() => undefined);
          }
          return;
        }
        scheduleRetry(currentGen);
      }
    }
    void connect();
    return () => {
      disposed = true;
      generation += 1;
      cleanupConnection();
      mock?.cancelAll();
    };
  }, [api, bridge, mock, runtime, loading, blocked, controlPlane?.session?.subject]);

  useEffect(() => {
    const getAvailability = api.getConsoleAvailability?.bind(api);
    if (connection !== 'connected' || !getAvailability) {
      setAvailability(undefined);
      return;
    }
    let disposed = false;
    let next: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const status = await getAvailability().catch(() => undefined);
      if (disposed) return;
      setAvailability(status);
      next = setTimeout(() => void refresh(), 10000);
    };
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(next);
    };
  }, [api, connection, controlPlane?.session?.subject]);

  return <ConsoleContext.Provider value={{
    api, state, page, setPage, settingsGroup, setSettingsGroup, connection, availability: connection === 'connected' ? availability : undefined,
    isMock: Boolean(mock) && !blocked, controlPlane, setControlPlane,
    selectThread: threadId => dispatch({ type: 'thread.select', threadId }),
    runWatchdogDrill: async () => {
      if (!mock) throw new Error('Watchdog 演练需要本地模拟模式。');
      await mock.runWatchdogDrill();
    },
    approve: async (id, proposalId) => { await api.approveAction(id, proposalId); },
    rejectAndReplan: async (id, instruction, proposalId) => { await api.rejectAndReplan(id, instruction, proposalId); },
    holdApproval: async (id, proposalId) => {
      if (!api.holdApproval) throw new Error('当前环境不支持锁定人工审核。');
      await api.holdApproval(id, proposalId);
    },
    setAuthorizationPolicy: async (policy: AuthorizationPolicy) => {
      if (!api.setAuthorizationPolicy) throw new Error('当前环境不支持修改授权模式。');
      const saved = await api.setAuthorizationPolicy(policy);
      dispatch({ type: 'policy.set', policy: saved });
      return saved;
    },
  }}>{children}</ConsoleContext.Provider>;
}
