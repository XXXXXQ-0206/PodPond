import { BellRing, Check, Send, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useConsole } from '../../state/ConsoleContext';
import type { NotificationWebhookConfig, NotifyEventName } from '../../types/domain';
import { Button } from '../shared/Button';
import { StatusBadge } from '../shared/StatusBadge';

const EVENT_OPTIONS: Array<{ id: NotifyEventName; label: string }> = [
  { id: 'pending_proposal', label: '新提案待审' },
  { id: 'auto_approved', label: '模型自动批准' },
  { id: 'auto_rejected_fallback', label: '自动驳回 / 降级人工' },
  { id: 'execution_completed', label: '执行与健康复查完成' },
];

export function NotificationSettings() {
  const { api, isMock, state } = useConsole();
  const snapshotConfig = state.snapshot.notificationSettings;
  const [config, setConfig] = useState<NotificationWebhookConfig>(
    snapshotConfig ?? {
      configured: false,
      enabled: false,
      maskedUrl: '',
      events: EVENT_OPTIONS.map(item => item.id),
    },
  );
  const [urlInput, setUrlInput] = useState('');
  const [enabled, setEnabled] = useState(config.enabled);
  const [events, setEvents] = useState<NotifyEventName[]>(config.events);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (isMock || !api.getNotificationWebhook) return;
    let active = true;
    void api.getNotificationWebhook().then(loaded => {
      if (!active) return;
      setConfig(loaded);
      setEnabled(loaded.enabled);
      setEvents(loaded.events);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [api, isMock]);

  const snapshotConfigured = snapshotConfig?.configured;
  const snapshotEnabled = snapshotConfig?.enabled;
  const snapshotMaskedUrl = snapshotConfig?.maskedUrl;
  const snapshotUsingEnvDefault = snapshotConfig?.usingEnvDefault;
  const snapshotEventsKey = snapshotConfig?.events.join(',');

  useEffect(() => {
    if (snapshotConfigured === undefined || snapshotEnabled === undefined || snapshotMaskedUrl === undefined || snapshotEventsKey === undefined) {
      return;
    }
    const nextEvents = snapshotEventsKey
      ? (snapshotEventsKey.split(',') as NotifyEventName[])
      : EVENT_OPTIONS.map(item => item.id);
    setConfig({
      configured: snapshotConfigured,
      enabled: snapshotEnabled,
      maskedUrl: snapshotMaskedUrl,
      events: nextEvents,
      ...(snapshotUsingEnvDefault !== undefined ? { usingEnvDefault: snapshotUsingEnvDefault } : {}),
    });
    setEnabled(snapshotEnabled);
    setEvents(nextEvents);
  }, [snapshotConfigured, snapshotEnabled, snapshotMaskedUrl, snapshotUsingEnvDefault, snapshotEventsKey]);

  if (isMock || !api.setNotificationWebhook) {
    return (
      <section className="settings-section" aria-labelledby="notify-webhook-heading">
        <div className="settings-section-heading">
          <h2 id="notify-webhook-heading">出站通知 Webhook</h2>
          <StatusBadge tone="info">连接控制面后可配置</StatusBadge>
        </div>
        <div className="settings-card">
          <div className="settings-row settings-group-row">
            <div className="settings-description">
              <h3>飞书 / 钉钉 / 企业微信 / Slack / 自定义 Webhook</h3>
              <p>连接真实控制面后，可在审批生成、无人应答自动审批或变更执行完成时异步推送告警摘要。</p>
            </div>
            <StatusBadge tone="info">模拟模式</StatusBadge>
          </div>
        </div>
      </section>
    );
  }

  function toggleEvent(eventId: NotifyEventName) {
    setEvents(prev => (prev.includes(eventId)
      ? (prev.length > 1 ? prev.filter(item => item !== eventId) : prev)
      : [...prev, eventId]));
  }

  async function save(clearUrl = false) {
    if (!api.setNotificationWebhook) return;
    setBusy(true);
    setFeedback(null);
    try {
      const saved = await api.setNotificationWebhook({
        enabled: clearUrl ? false : enabled,
        ...(urlInput.trim() && !clearUrl ? { url: urlInput.trim() } : {}),
        events,
        clearUrl,
      });
      setConfig(saved);
      setEnabled(saved.enabled);
      setEvents(saved.events);
      if (clearUrl || urlInput.trim()) setUrlInput('');
      setFeedback({
        tone: 'success',
        text: clearUrl
          ? '已清除已保存的出站通知 Webhook。'
          : saved.enabled
            ? `出站通知已启用（${saved.maskedUrl}）。`
            : '通知配置已保存（当前处于停用状态）。',
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : '保存通知配置失败。' });
    } finally {
      setBusy(false);
    }
  }

  async function testWebhook() {
    if (!api.testNotificationWebhook) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.testNotificationWebhook();
      setFeedback({
        tone: res.ok ? 'success' : 'error',
        text: res.ok
          ? `测试消息发送成功（HTTP ${res.statusCode} · ${res.latencyMs} ms）。`
          : `测试发送失败（${res.detail} · ${res.latencyMs} ms）。`,
      });
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : '发送测试失败。' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-section" aria-labelledby="notify-webhook-heading">
      <div className="settings-section-heading">
        <h2 id="notify-webhook-heading">出站通知 Webhook</h2>
        <StatusBadge tone={config.enabled ? 'healthy' : 'info'}>
          {config.enabled ? '已启用' : config.configured ? '已配置但停用' : '未配置'}
        </StatusBadge>
      </div>

      <div className="settings-card">
        <div className="settings-row settings-group-row">
          <div className="settings-description">
            <h3 id="notify-enable-title"><BellRing size={14} /> 启用异步 Webhook 告警通知</h3>
            <p>支持 HTTPS 地址或本机回环 HTTP。自动适配通用 JSON、飞书、钉钉与企业微信文本格式，地址脱敏保存。</p>
          </div>
          <button
            type="button"
            className="settings-switch"
            role="switch"
            aria-labelledby="notify-enable-title"
            aria-checked={enabled}
            onClick={() => setEnabled(!enabled)}
          >
            <span />
          </button>
        </div>

        <div className="settings-row settings-group-row">
          <div className="settings-description">
            <h3>Webhook 地址</h3>
            <p>{config.configured ? `当前已保存：${config.maskedUrl}（留空保持不变）` : '填入 HTTPS Webhook URL'}</p>
          </div>
          <div className="settings-value">
            <input
              type="url"
              aria-label="Webhook 地址"
              placeholder={config.configured ? config.maskedUrl : 'https://open.feishu.cn/open-apis/bot/v2/hook/...'}
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              style={{ minWidth: 280 }}
            />
          </div>
        </div>

        <div className="settings-row settings-group-row">
          <div className="settings-description">
            <h3>触发通知事件</h3>
            <p>选择需要推送到通知频道的关键审批与执行生命周期事件。</p>
          </div>
          <div className="settings-value brand-state-control" style={{ flexWrap: 'wrap', gap: 6 }}>
            {EVENT_OPTIONS.map(option => (
              <button
                key={option.id}
                type="button"
                aria-pressed={events.includes(option.id)}
                onClick={() => toggleEvent(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row settings-group-row">
          <div className="settings-description">
            <h3>保存与验证</h3>
            <p>每次发送测试通知或更新配置均记入系统只读审计。</p>
          </div>
          <div className="settings-actions">
            {config.configured && (
              <Button type="button" variant="danger" disabled={busy} icon={<Trash2 size={13} />}
                onClick={() => void save(true)}>清除</Button>
            )}
            {config.configured && api.testNotificationWebhook && (
              <Button type="button" variant="secondary" disabled={busy} icon={<Send size={13} />}
                onClick={() => void testWebhook()}>发送测试</Button>
            )}
            <Button type="button" variant="primary" disabled={busy} icon={<Check size={14} />}
              onClick={() => void save(false)}>{busy ? '保存中…' : '保存通知配置'}</Button>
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
