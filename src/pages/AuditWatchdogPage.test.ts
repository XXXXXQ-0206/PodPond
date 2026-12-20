// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RestApiClient } from '../services/apiClient';
import { initialSnapshot } from '../services/mockData';
import { ConsoleContext, type ConsoleContextValue } from '../state/ConsoleContext';
import { createInitialState } from '../state/consoleReducer';
import { AuditWatchdogPage } from './AuditWatchdogPage';

describe('AuditWatchdogPage status and decision mappings', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('maps OFFLINE watchdog status with danger tone and maps cancelled and mock uppercase audit decisions', async () => {
    const snapshot = structuredClone(initialSnapshot);
    snapshot.watchdogLogs = [
      { id: 'w-off', time: '12:00:00', worker: 'Worker-01', heartbeat: '910s', status: 'OFFLINE', loops: '0', action: '长时间未收到心跳，已标记离线' },
    ];
    snapshot.auditLogs = [
      { id: 'a-1', time: '12:00:01', actor: 'sre', thread: 'T-104', tool: 't1', target: 'order-api', risk: 'READ_ONLY', decision: 'cancelled', detail: 'd1' },
      { id: 'a-2', time: '12:00:02', actor: 'sre', thread: 'T-104', tool: 't2', target: 'order-api', risk: 'HIGH_RISK', decision: 'INTERCEPTED_HITL', detail: 'd2' },
      { id: 'a-3', time: '12:00:03', actor: 'sre', thread: 'T-104', tool: 't3', target: 'order-api', risk: 'LOW', decision: 'AUTO_ALLOWED', detail: 'd3' },
      { id: 'a-4', time: '12:00:04', actor: 'sre', thread: 'T-104', tool: 't4', target: 'order-api', risk: 'HIGH_RISK', decision: 'HUMAN_APPROVED', detail: 'd4' },
      { id: 'a-5', time: '12:00:05', actor: 'sre', thread: 'T-104', tool: 't5', target: 'order-api', risk: 'HIGH_RISK', decision: 'REJECTED_STEERED', detail: 'd5' },
      { id: 'a-6', time: '12:00:06', actor: 'sre', thread: 'T-104', tool: 't6', target: 'order-api', risk: 'READ_ONLY', decision: 'DISPATCHED', detail: 'd6' },
      { id: 'a-7', time: '12:00:07', actor: 'sre', thread: 'T-104', tool: 't7', target: 'order-api', risk: 'READ_ONLY', decision: 'COMPLETED', detail: 'd7' },
      { id: 'a-8', time: '12:00:08', actor: 'sre', thread: 'T-104', tool: 't8', target: 'order-api', risk: 'READ_ONLY', decision: 'CANCELLED', detail: 'd8' },
    ];

    const context: ConsoleContextValue = {
      api: new RestApiClient('/api/v1'),
      state: createInitialState(snapshot),
      isMock: false,
      connection: 'connected',
      controlPlane: undefined,
      setControlPlane: vi.fn(),
      page: 'audit',
      setPage: vi.fn(),
      selectThread: vi.fn(),
      runWatchdogDrill: vi.fn(),
      approve: vi.fn(),
      rejectAndReplan: vi.fn(),
    };

    await act(async () => {
      root.render(
        createElement(
          ConsoleContext.Provider,
          { value: context },
          createElement(AuditWatchdogPage, { onOpenApproval: vi.fn() }),
        ),
      );
    });

    // OFFLINE must not fall back to healthy / "已记录"
    const watchdogBadges = Array.from(container.querySelectorAll('.badge')).filter(b => b.textContent === '已离线');
    expect(watchdogBadges.length).toBeGreaterThanOrEqual(2);
    expect(watchdogBadges.every(b => b.classList.contains('critical') || b.classList.contains('warning'))).toBe(true);

    // None of the 8 audit rows should collapse to generic "已记录"
    const auditTableBadges = Array.from(container.querySelectorAll('.audit-table-panel tbody .badge')).map(b => b.textContent);
    expect(auditTableBadges).toHaveLength(8);
    expect(auditTableBadges).not.toContain('已记录');
    expect(auditTableBadges[0]).toBe('已取消');
    expect(auditTableBadges[7]).toBe('已取消');
  });
});
