import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { Button } from '../shared/Button';
import type {
  KeyBalanceInfo,
  ModelApi,
  ModelPoolKey,
  ModelProfile,
  ProfileInput,
} from '../../types/model';

type Directory = Awaited<ReturnType<ModelApi['list']>>;
type Feedback = { kind: 'error' | 'success'; text: string };

function message(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : '操作失败，请重试。';
}

function formatBalanceText(balance?: KeyBalanceInfo): { text: string; tone: 'ok' | 'empty' | 'muted'; title?: string } {
  if (!balance) return { text: '余额未查询', tone: 'muted' };
  if (!balance.supported) {
    return {
      text: balance.error ? `查询失败: ${balance.error}` : '接口不支持余额查询',
      tone: 'muted',
      title: `检查时间: ${balance.checkedAt}`,
    };
  }
  if (balance.error && balance.totalBalance === undefined) {
    return { text: balance.error, tone: 'empty', title: `检查时间: ${balance.checkedAt}` };
  }
  const currency = balance.currency || 'CNY';
  const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : `${currency} `;
  const total = balance.totalBalance ?? '0.00';
  const details = [
    `货币: ${currency}`,
    balance.toppedUpBalance !== undefined ? `充值: ${balance.toppedUpBalance}` : '',
    balance.grantedBalance !== undefined ? `赠金: ${balance.grantedBalance}` : '',
    `更新时间: ${balance.checkedAt}`,
  ].filter(Boolean).join(' · ');

  if (!balance.available || Number(total) <= 0) {
    return { text: `${symbol}${total} · 已用尽`, tone: 'empty', title: details };
  }
  return { text: `余额 ${symbol}${total}`, tone: 'ok', title: details };
}

function statusBadgeText(item: ModelPoolKey): { label: string; cls: string } | null {
  if (!item.enabled) return { label: '已停用', cls: 'muted' };
  if (item.status === 'exhausted') return { label: '余额耗尽', cls: 'danger' };
  if (item.status === 'invalid') return { label: '密钥无效', cls: 'danger' };
  if (item.status === 'rate_limited') return { label: '限流冷却', cls: 'warn' };
  if (item.status === 'error') return { label: '异常', cls: 'warn' };
  return null;
}

function ProfileEditor({
  profile,
  busy,
  onCancel,
  onSave,
}: {
  profile: ModelProfile | null;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: ProfileInput) => void;
}) {
  const name = useRef<HTMLInputElement>(null);
  const [failoverEnabled, setFailoverEnabled] = useState(profile?.failoverEnabled ?? true);
  useEffect(() => {
    name.current?.focus();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const value = (key: string) => String(fields.get(key) ?? '').trim();
    const keysText = value('keysText');
    onSave({
      ...(profile && { id: profile.id }),
      name: value('name'),
      model: value('model'),
      baseUrl: value('baseUrl'),
      failoverEnabled,
      ...(keysText && { keysText }),
    });
  }

  return (
    <form className="settings-editor" onSubmit={submit} aria-label={profile ? '编辑配置' : '新建配置'}>
      <h3>{profile ? '编辑供应商与模型配置' : '新建供应商与号池配置'}</h3>
      <fieldset disabled={busy}>
        <label>
          供应商 / 配置名称
          <input
            ref={name}
            name="name"
            required
            maxLength={80}
            defaultValue={profile?.name ?? ''}
            placeholder="例如 DeepSeek、Qwen 备用"
          />
        </label>
        <label>
          模型 ID
          <input
            name="model"
            required
            maxLength={128}
            list="podpond-model-presets"
            className="mono"
            defaultValue={profile?.model ?? 'deepseek-flash'}
            placeholder="deepseek-flash 或 deepseek-pro"
            autoCapitalize="none"
            spellCheck={false}
          />
          <datalist id="podpond-model-presets">
            <option value="deepseek-flash" />
            <option value="deepseek-pro" />
          </datalist>
        </label>
        <label className="settings-wide">
          API 基址
          <input
            name="baseUrl"
            type="url"
            required
            maxLength={500}
            className="mono"
            defaultValue={profile?.baseUrl ?? 'https://api.deepseek.com'}
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <label className="settings-wide">
          {profile ? '追加新的 API Key（支持多行/逗号分隔，留空保留现有号池）' : 'API Key（支持粘贴多行或逗号分隔批量添加号池）'}
          <textarea
            name="keysText"
            rows={3}
            required={!profile?.hasKey}
            maxLength={32000}
            spellCheck={false}
            className="mono settings-textarea"
            placeholder={profile?.hasKey ? '留空保留当前号池；更改 API 基址时请填入新 Key' : '可一次输入一条或多条 Key（每行一条或英文逗号分隔）'}
          />
        </label>
        <label className="settings-wide settings-checkbox-row">
          <input
            type="checkbox"
            checked={failoverEnabled}
            onChange={e => setFailoverEnabled(e.target.checked)}
          />
          <span>当该供应商下所有 Key 用尽或服务故障时，自动切换到备用供应商</span>
        </label>
      </fieldset>
      <div className="settings-actions">
        <Button type="button" disabled={busy} onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" disabled={busy} variant="primary">
          {busy ? '保存中…' : '保存配置'}
        </Button>
      </div>
    </form>
  );
}

function AddPoolKeysForm({
  profileName,
  busy,
  onCancel,
  onSubmit,
}: {
  profileName: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (keysText: string, labelPrefix: string) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    area.current?.focus();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const keysText = String(fields.get('keysText') ?? '').trim();
    const labelPrefix = String(fields.get('labelPrefix') ?? '').trim() || 'Key';
    if (!keysText) return;
    onSubmit(keysText, labelPrefix);
  }

  return (
    <form className="settings-editor settings-pool-add" onSubmit={submit} aria-label={`为 ${profileName} 添加 Key`}>
      <h3>为「{profileName}」批量添加号池 Key</h3>
      <fieldset disabled={busy}>
        <label>
          标签前缀
          <input name="labelPrefix" defaultValue="Key" maxLength={32} placeholder="例如 DeepSeek" />
        </label>
        <label className="settings-wide">
          API Key 列表（每行一条或使用逗号分隔）
          <textarea
            ref={area}
            name="keysText"
            required
            rows={3}
            maxLength={32000}
            spellCheck={false}
            className="mono settings-textarea"
            placeholder="sk-...,&#10;sk-..."
          />
        </label>
      </fieldset>
      <div className="settings-actions">
        <Button type="button" disabled={busy} onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" disabled={busy} variant="primary">
          {busy ? '添加并查询余额…' : '加入号池'}
        </Button>
      </div>
    </form>
  );
}

export function ModelProfiles({ api }: { api: ModelApi }) {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const lock = useRef(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [editor, setEditor] = useState<ModelProfile | 'new' | null>(null);
  const [addingToProfileId, setAddingToProfileId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const sequence = useRef<symbol | null>(null);

  const refresh = useCallback(async () => {
    const version = Symbol();
    sequence.current = version;
    setLoading(true);
    try {
      const result = await api.list();
      if (version === sequence.current) setDirectory(result);
    } catch (error) {
      if (version === sequence.current) {
        setDirectory(null);
        setFeedback({ kind: 'error', text: message(error) });
      }
    } finally {
      if (version === sequence.current) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    return () => {
      sequence.current = null;
    };
  }, [refresh]);

  async function run(label: string, action: () => Promise<string>, reload = true) {
    if (lock.current) return;
    lock.current = true;
    setBusy(label);
    setFeedback(null);
    try {
      const result = await action();
      setFeedback({ kind: 'success', text: result });
      if (reload) await refresh();
    } catch (error) {
      setFeedback({ kind: 'error', text: message(error) });
    } finally {
      setBusy('');
      lock.current = false;
    }
  }

  function edit(target: ModelProfile | 'new') {
    setFeedback(null);
    setDeleting(null);
    setAddingToProfileId(null);
    setEditor(target);
  }

  const totalKeys = directory?.profiles.reduce((sum, p) => sum + (p.keys?.length ?? 0), 0) ?? 0;

  return (
    <section className="settings-section" aria-labelledby="models-heading">
      <div className="settings-section-heading">
        <h2 id="models-heading">模型、号池与自动切换</h2>
        <div className="settings-actions">
          {totalKeys > 0 && (
            <Button
              icon={<RefreshCw size={13} />}
              disabled={!!busy || loading || !!editor || !directory}
              onClick={() =>
                void run('refresh-all-balances', async () => {
                  const res = await api.refreshBalances();
                  return `已刷新 ${res.updated} 条 Key 的余额状态`;
                })
              }
            >
              {busy === 'refresh-all-balances' ? '查询余额中…' : '刷新全部余额'}
            </Button>
          )}
          <Button
            icon={<Plus size={14} />}
            disabled={!!busy || loading || !!editor || !directory}
            onClick={() => edit('new')}
          >
            新建供应商
          </Button>
        </div>
      </div>

      <div className="settings-card" aria-busy={loading || !!busy}>
        {!directory ? (
          <div className="settings-row">
            <span>{loading ? '正在读取模型配置…' : '无法读取本机配置'}</span>
            {!loading && (
              <Button
                onClick={() => {
                  setFeedback(null);
                  void refresh();
                }}
              >
                重新读取
              </Button>
            )}
          </div>
        ) : directory.profiles.length === 0 ? (
          <div className="settings-row">
            <div>
              <h3>尚无模型配置</h3>
              <p>添加兼容 Chat Completions 的模型供应商（支持同供应商多 Key 号池与跨供应商自动故障切换）。</p>
            </div>
          </div>
        ) : (
          directory.profiles.map((profile, profileIdx) => {
            const keys = profile.keys ?? [];
            const readyCount = keys.filter(k => k.enabled && k.status !== 'exhausted' && k.status !== 'invalid').length;
            const isActiveProfile = directory.activeId === profile.id;
            return (
              <div className="settings-profile" key={profile.id}>
                <div className="settings-row">
                  <div className="settings-description">
                    <h3>
                      {profile.name}
                      {isActiveProfile ? (
                        <span className="settings-active">
                          <Check size={12} />
                          当前优先
                        </span>
                      ) : (
                        <span className="pool-backup-tag">备用顺位 #{profileIdx + 1}</span>
                      )}
                      {keys.length > 0 && (
                        <span className="pool-count-pill">
                          号池 {readyCount}/{keys.length} 可用
                        </span>
                      )}
                    </h3>
                    <p className="settings-model-id">
                      {profile.model} · {profile.baseUrl}
                    </p>
                  </div>
                  <div className="settings-actions">
                    {!isActiveProfile && (
                      <Button
                        disabled={!!busy || !!editor}
                        onClick={() =>
                          void run('activate', async () => {
                            await api.activate(profile.id);
                            setDeleting(null);
                            return '已设为首选供应商 ' + profile.name;
                          })
                        }
                      >
                        设为优先
                      </Button>
                    )}
                    {directory.profiles.length > 1 && (
                      <>
                        <Button
                          aria-label={`上移 ${profile.name}`}
                          disabled={!!busy || !!editor || profileIdx === 0}
                          onClick={() =>
                            void run('move-up', async () => {
                              await api.move(profile.id, 'up');
                              return `已调整「${profile.name}」备用顺位`;
                            })
                          }
                        >
                          <ArrowUp size={12} />
                        </Button>
                        <Button
                          aria-label={`下移 ${profile.name}`}
                          disabled={!!busy || !!editor || profileIdx === directory.profiles.length - 1}
                          onClick={() =>
                            void run('move-down', async () => {
                              await api.move(profile.id, 'down');
                              return `已调整「${profile.name}」备用顺位`;
                            })
                          }
                        >
                          <ArrowDown size={12} />
                        </Button>
                      </>
                    )}
                    <Button
                      disabled={!!busy || !!editor}
                      onClick={() => {
                        setFeedback(null);
                        setDeleting(null);
                        setAddingToProfileId(addingToProfileId === profile.id ? null : profile.id);
                      }}
                    >
                      添加 Key
                    </Button>
                    <Button disabled={!!busy || !!editor} onClick={() => edit(profile)}>
                      编辑
                    </Button>
                    <Button
                      disabled={!!busy || !!editor}
                      onClick={() => {
                        setFeedback(null);
                        setDeleting(profile.id);
                      }}
                    >
                      删除
                    </Button>
                  </div>
                </div>

                <div className="pool-failover-bar">
                  <label className="settings-checkbox-row">
                    <input
                      type="checkbox"
                      checked={profile.failoverEnabled}
                      disabled={!!busy || !!editor}
                      onChange={e =>
                        void run('failover', async () => {
                          await api.setFailover(profile.id, e.target.checked);
                          return e.target.checked
                            ? `已为「${profile.name}」启用用尽后跨供应商自动切换`
                            : `已关闭「${profile.name}」跨供应商自动切换`;
                        })
                      }
                    />
                    <span>
                      同供应商 Key 用尽时自动切下一条；本供应商全部用完/异常时自动切到下一备用供应商
                    </span>
                  </label>
                </div>

                {keys.length > 0 && (
                  <div className="pool-key-list" role="list" aria-label={`${profile.name} API Key 号池`}>
                    {keys.map(keyEntry => {
                      const bal = formatBalanceText(keyEntry.balance);
                      const statusBadge = statusBadgeText(keyEntry);
                      const isPrimaryKey = profile.activeKeyId === keyEntry.id;
                      return (
                        <div className="pool-key-row" role="listitem" key={keyEntry.id}>
                          <div className="pool-key-info">
                            <span className="pool-key-label">{keyEntry.label}</span>
                            <code className="pool-key-mask">{keyEntry.maskedKey}</code>
                            {isPrimaryKey && (
                              <span className="settings-active">
                                <Check size={11} />
                                当前选用
                              </span>
                            )}
                            {statusBadge && (
                              <span className={`pool-status-pill ${statusBadge.cls}`} title={keyEntry.lastError}>
                                <ShieldAlert size={11} />
                                {statusBadge.label}
                              </span>
                            )}
                            <span className={`pool-balance-pill ${bal.tone}`} title={bal.title}>
                              {bal.text}
                            </span>
                          </div>
                          <div className="settings-actions">
                            {!isPrimaryKey && keyEntry.enabled && (
                              <Button
                                disabled={!!busy || !!editor}
                                onClick={() =>
                                  void run('activate-key', async () => {
                                    await api.activateKey(profile.id, keyEntry.id);
                                    return `已切换至 ${profile.name} / ${keyEntry.label}`;
                                  })
                                }
                              >
                                优先使用
                              </Button>
                            )}
                            <Button
                              disabled={!!busy || !!editor}
                              onClick={() =>
                                void run(`bal:${keyEntry.id}`, async () => {
                                  await api.refreshBalances({ profileId: profile.id, keyId: keyEntry.id });
                                  return `已更新 ${keyEntry.label} 余额`;
                                })
                              }
                            >
                              {busy === `bal:${keyEntry.id}` ? '查询中…' : '查余额'}
                            </Button>
                            <Button
                              disabled={!!busy || !!editor}
                              onClick={() =>
                                void run(`test:${keyEntry.id}`, async () => {
                                  const result = await api.test(profile.id, keyEntry.id);
                                  return `${profile.name}/${keyEntry.label} 连接成功 · ${result.model} · ${result.latencyMs} ms`;
                                })
                              }
                            >
                              {busy === `test:${keyEntry.id}` ? '测试中…' : '测试'}
                            </Button>
                            <Button
                              disabled={!!busy || !!editor}
                              onClick={() =>
                                void run('toggle-key', async () => {
                                  await api.setKeyEnabled(profile.id, keyEntry.id, !keyEntry.enabled);
                                  return keyEntry.enabled ? `已停用 ${keyEntry.label}` : `已启用 ${keyEntry.label}`;
                                })
                              }
                            >
                              {keyEntry.enabled ? '停用' : '启用'}
                            </Button>
                            {keys.length > 1 && (
                              <Button
                                disabled={!!busy || !!editor}
                                onClick={() =>
                                  void run('remove-key', async () => {
                                    await api.removeKey(profile.id, keyEntry.id);
                                    return `已移除 ${keyEntry.label}`;
                                  })
                                }
                              >
                                移除
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {addingToProfileId === profile.id && (
                  <AddPoolKeysForm
                    profileName={profile.name}
                    busy={!!busy}
                    onCancel={() => setAddingToProfileId(null)}
                    onSubmit={(keysText, labelPrefix) =>
                      void run('add-keys', async () => {
                        const res = await api.addKeys({ profileId: profile.id, keysText, labelPrefix });
                        setAddingToProfileId(null);
                        return `已向「${profile.name}」新增 ${res.added} 条 Key${res.skippedDuplicates ? `（跳过 ${res.skippedDuplicates} 条重复）` : ''}，已自动查验余额`;
                      })
                    }
                  />
                )}

                {deleting === profile.id && (
                  <div className="settings-confirm">
                    <span>删除「{profile.name}」及号池内全部 {keys.length} 条本机密钥？</span>
                    <div className="settings-actions">
                      <Button disabled={!!busy} onClick={() => setDeleting(null)}>
                        取消
                      </Button>
                      <Button
                        variant="danger"
                        disabled={!!busy}
                        onClick={() =>
                          void run('delete', async () => {
                            await api.remove(profile.id);
                            setDeleting(null);
                            return '已删除 ' + profile.name;
                          })
                        }
                      >
                        确认删除
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        {editor && (
          <ProfileEditor
            key={editor === 'new' ? 'new' : editor.id}
            profile={editor === 'new' ? null : editor}
            busy={!!busy}
            onCancel={() => {
              setEditor(null);
              setFeedback(null);
            }}
            onSave={input =>
              void run('save', async () => {
                await api.save(input);
                setEditor(null);
                return '已保存 ' + input.name;
              })
            }
          />
        )}
      </div>
      {feedback && (
        <p className={'settings-feedback ' + feedback.kind} role={feedback.kind === 'error' ? 'alert' : 'status'}>
          {feedback.text}
        </p>
      )}
    </section>
  );
}
