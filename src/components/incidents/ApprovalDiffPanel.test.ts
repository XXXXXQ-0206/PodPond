// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalDiff, Thread } from '../../types/domain';
import { ApprovalDiffPanel } from './ApprovalDiffPanel';

const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;

function sampleThread(approval: ApprovalDiff): Thread {
  return {
    id: 'T-scale',
    target: 'order-api',
    namespace: 'demo-app',
    alertName: 'HighCPU',
    severity: 'warning',
    status: 'pending_approval',
    workerId: 'Worker-01',
    routingMode: 'Guardrail',
    createdAt: '20:00:00',
    durationMs: 100,
    totalTokens: 50,
    metricsProfile: { cpuSeries: [85], memorySeries: [100], errorSeries: [0], labels: ['now'], limitMi: 512 },
    pendingApproval: approval,
    postMortem: null,
    steps: [],
  };
}

describe('ApprovalDiffPanel auto-review states', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('shows timeout countdown and allows locking to manual approval', async () => {
    const onHoldAutoReview = vi.fn(async () => undefined);
    const approval: ApprovalDiff = {
      id: 'proposal-1',
      title: '将 order-api 扩容至 2 副本',
      toolName: 'k8s_scale_deployment',
      riskLevel: 'HIGH_RISK',
      targetResource: 'deployment/order-api',
      reason: 'CPU 负载偏高',
      resolutionType: 'scale',
      replicas: 2,
      yamlDiff: [{ kind: 'add', text: 'replicas: 2' }],
      reviewPolicy: 'timeout_auto',
      autoReviewStatus: 'scheduled',
      autoReviewAt: new Date(Date.now() + 25_000).toISOString(),
    };

    await act(async () => {
      root.render(
        createElement(ApprovalDiffPanel, {
          thread: sampleThread(approval),
          proposal: approval,
          disposition: 'pending',
          onApprove: vi.fn(async () => undefined),
          onReject: vi.fn(async () => undefined),
          onHoldAutoReview,
        }),
      );
    });

    expect(container.textContent).toContain('无人应答自动审批');
    const lockBtn = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('锁定为人工审核'),
    ) as HTMLButtonElement | undefined;
    expect(lockBtn).toBeDefined();

    await act(async () => {
      lockBtn?.click();
    });
    expect(onHoldAutoReview).toHaveBeenCalledWith('T-scale', 'proposal-1');
  });

  it('displays fallback reason when model review declines or relay is offline', async () => {
    const approval: ApprovalDiff = {
      id: 'proposal-2',
      title: '恢复 redis-store',
      toolName: 'k8s_scale_deployment',
      riskLevel: 'HIGH_RISK',
      targetResource: 'deployment/redis-store',
      reason: 'Redis 实例数为 0',
      resolutionType: 'restore_redis',
      yamlDiff: [{ kind: 'add', text: 'replicas: 1' }],
      reviewPolicy: 'full_auto',
      autoReviewStatus: 'fallback_manual',
      autoReviewReason: '模型中继当前离线，请人工确认',
    };

    await act(async () => {
      root.render(
        createElement(ApprovalDiffPanel, {
          thread: sampleThread(approval),
          proposal: approval,
          disposition: 'pending',
          onApprove: vi.fn(async () => undefined),
          onReject: vi.fn(async () => undefined),
        }),
      );
    });

    expect(container.textContent).toContain('已安全降级为人工审核');
    expect(container.textContent).toContain('模型中继当前离线');
  });
});
