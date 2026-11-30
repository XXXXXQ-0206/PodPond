import { AlertTriangle, Bot, Check, Clock, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useConsole } from '../../state/ConsoleContext';
import type { AuthorizationMode, AuthorizationPolicy } from '../../types/domain';
import { Button } from '../shared/Button';
import { StatusBadge } from '../shared/StatusBadge';

const MODE_OPTIONS: Array<{
  mode: AuthorizationMode;
  title: string;
  subtitle: string;
  badge: string;
  tone: 'info' | 'warning' | 'healthy';
}> = [
  {
    mode: 'manual',
    title: '手动审批（默认）',
    subtitle: '所有高危变更（扩缩容、内存上调、镜像回滚、Redis 恢复）均挂起等待值班人员明确批准。',
    badge: '最稳妥',
    tone: 'info',
  },
  {
    mode: 'timeout_auto',
    title: '无人应答自动审批',
    subtitle: '生成方案后先通知值班人员并开启倒计时；超时未处置且未锁定时，自动提交在线模型独立复核并决定执行。',
    badge: '兼顾时效',
    tone: 'warning',
  },
  {
    mode: 'full_auto',
    title: '全自动模型审批',
    subtitle: '跳过人工等待，高危变更通过集群 Dry-Run 后立即交由在线模型独立复核安全性并自动批准执行，全程留痕审计。',
    badge: '极速自愈',
    tone: 'healthy',
  },
];

const TIMEOUT_PRESETS = [15, 30, 60, 180, 300] as const;

export function AuthorizationSettings() {
  const { state, availability, isMock, setAuthorizationPolicy } = useConsole();
  const savedPolicy: AuthorizationPolicy = state.snapshot.authorizationPolicy ?? { mode: 'manual', timeoutSeconds: 60 };
  const [mode, setMode] = useState<AuthorizationMode>(savedPolicy.mode);
  const [timeoutSeconds, setTimeoutSeconds] = useState<number>(savedPolicy.timeoutSeconds);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setMode(savedPolicy.mode);
    setTimeoutSeconds(savedPolicy.timeoutSeconds);
  }, [savedPolicy.mode, savedPolicy.timeoutSeconds]);

  const relayOffline = !isMock && availability?.modelRelay !== 'online';
  const dirty = mode !== savedPolicy.mode || timeoutSeconds !== savedPolicy.timeoutSeconds;

  async function applyPolicy(targetMode: AuthorizationMode, targetTimeout: number) {
    if (!setAuthorizationPolicy) return;
    const bounded = Math.max(15, Math.min(3600, Math.round(targetTimeout)));
    setBusy(true);
    setFeedback(null);
    try {
      const saved = await setAuthorizationPolicy({ mode: targetMode, timeoutSeconds: bounded });
      setMode(saved.mode);
      setTimeoutSeconds(saved.timeoutSeconds);
      setFeedback({
        tone: 'success',
        text: saved.mode === 'manual'
          ? '已切回手动审批，所有待审自动调度均已中止。'
          : saved.mode === 'timeout_auto'
            ? `已启用无人应答自动审批（超时 ${saved.timeoutSeconds}s 后模型接管）。`
            : '已启用全自动模型审批，高危提案将直接进入模型安全复核流程。',
      });
    } catch (error) {
      setFeedback({
        tone: 'error',
        text: error instanceof Error ? error.message : '保存审批权限模式失败，请重试。',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-section" aria-labelledby="auth-policy-heading">
      <div className="settings-section-heading">
        <h2 id="auth-policy-heading">危险操作审批权限分级</h2>
        <StatusBadge tone={savedPolicy.mode === 'manual' ? 'info' : savedPolicy.mode === 'timeout_auto' ? 'warning' : 'healthy'}>
          {savedPolicy.mode === 'manual' ? '当前：手动审批' : savedPolicy.mode === 'timeout_auto' ? `当前：超时自动 (${savedPolicy.timeoutSeconds}s)` : '当前：全自动模型审批'}
        </StatusBadge>
      </div>

      <div className="settings-card">
        <div className="auth-tier-grid" role="radiogroup" aria-label="审批权限模式">
          {MODE_OPTIONS.map((option) => {
            const selected = mode === option.mode;
            const Icon = option.mode === 'manual' ? ShieldCheck : option.mode === 'timeout_auto' ? Clock : Bot;
            return (
              <button
                key={option.mode}
                type="button"
                role="radio"
                aria-checked={selected}
                className={'auth-tier-card' + (selected ? ' is-selected' : '')}
                onClick={() => {
                  setMode(option.mode);
                  setFeedback(null);
                }}
              >
                <div className="auth-tier-head">
                  <span className="auth-tier-title"><Icon size={15} />{option.title}</span>
                  <StatusBadge tone={option.tone}>{option.badge}</StatusBadge>
                </div>
                <p className="auth-tier-desc">{option.subtitle}</p>
              </button>
            );
          })}
        </div>

        {mode === 'timeout_auto' && (
          <div className="settings-row settings-group-row">
            <div className="settings-description">
              <h3>无人应答自动接管倒计时</h3>
              <p>待审方案生成后先等待值班人员处置；到达超时阈值后自动触发模型独立安全复核（15 - 3600 秒）。</p>
            </div>
            <div className="settings-value auth-timeout-controls">
              <div className="brand-state-control" aria-label="预设等待时间">
                {TIMEOUT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={timeoutSeconds === preset}
                    onClick={() => setTimeoutSeconds(preset)}
                  >
                    {preset < 60 ? `${preset}s` : `${preset / 60}m`}
                  </button>
                ))}
              </div>
              <label className="auth-timeout-input-wrap">
                <input
                  type="number"
                  aria-label="自定义超时秒数"
                  min={15}
                  max={3600}
                  value={timeoutSeconds}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    if (Number.isFinite(next)) setTimeoutSeconds(next);
                  }}
                />
                <span>秒</span>
              </label>
            </div>
          </div>
        )}

        {mode !== 'manual' && relayOffline && (
          <div className="settings-row settings-group-row auth-relay-warning" role="status">
            <div className="settings-description">
              <h3><AlertTriangle size={14} /> 模型中继当前离线</h3>
              <p>未连接可用模型中继时，即使触发无人应答或全自动流程，系统也会自动安全降级为“手动审批”，绝不盲目更改集群。</p>
            </div>
            <StatusBadge tone="warning">自动安全降级</StatusBadge>
          </div>
        )}

        <div className="settings-row settings-group-row">
          <div className="settings-description">
            <h3>应用权限策略</h3>
            <p>支持热切换并写入策略审计日志；切回“手动审批”会立刻取消未执行的定时自动审核。</p>
          </div>
          <div className="settings-actions">
            {savedPolicy.mode !== 'manual' && (
              <Button
                type="button"
                variant="danger"
                disabled={busy || !setAuthorizationPolicy}
                onClick={() => void applyPolicy('manual', savedPolicy.timeoutSeconds)}
              >
                切回手动审批
              </Button>
            )}
            <Button
              type="button"
              variant="primary"
              disabled={busy || !dirty || !setAuthorizationPolicy}
              icon={<Check size={14} />}
              onClick={() => void applyPolicy(mode, timeoutSeconds)}
            >
              {busy ? '保存中…' : '保存权限策略'}
            </Button>
          </div>
        </div>
      </div>

      {feedback && (
        <p className={`settings-feedback ${feedback.tone}`} role="status">
          {feedback.text}
        </p>
      )}
    </section>
  );
}
