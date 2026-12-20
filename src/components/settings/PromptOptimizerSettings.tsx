import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../shared/Button';
import type { RelayModelOption } from '../../types/domain';
import type { PromptOptimizerReasoningEffort } from '../../types/model';
import { useConsole } from '../../state/ConsoleContext';
import { DEFAULT_MODEL_ID, mergeModelCatalog } from '../brand/modelPreference';
import {
  DEFAULT_FEW_SHOT_LIBRARY,
  DEFAULT_OPTIMIZER_FEW_SHOT,
  DEFAULT_OPTIMIZER_PROMPT,
  DEFAULT_OPTIMIZER_SETTINGS,
  MAX_FEW_SHOTS,
  isDefaultOptimizerFewShot,
  isDefaultOptimizerPrompt,
  sameOptimizerSettings,
  saveOptimizerSettings,
  useOptimizerSettings,
  type PromptOptimizerSettings,
} from '../brand/promptOptimizer';

const REASONING_OPTIONS: ReadonlyArray<{ value: PromptOptimizerReasoningEffort; label: string }> = [
  { value: 'off', label: '最快（不思考）' },
  { value: 'inherit', label: '和当前会话一样' },
  { value: 'low', label: '低' },
  { value: 'high', label: '高' },
  { value: 'max', label: '最高' },
];

export function PromptOptimizerSettings() {
  const { availability } = useConsole();
  const saved = useOptimizerSettings();
  const [draft, setDraft] = useState<PromptOptimizerSettings>(saved);
  const baselineRef = useRef<PromptOptimizerSettings>(saved);
  const [statusMessage, setStatusMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [localModels, setLocalModels] = useState<RelayModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  useEffect(() => {
    setDraft(prev => (sameOptimizerSettings(prev, baselineRef.current) ? saved : prev));
    baselineRef.current = saved;
  }, [saved]);

  async function refreshModels() {
    const modelApi = window.modelApi;
    if (!modelApi?.list) return;
    setLoadingModels(true);
    try {
      const dir = await modelApi.list();
      const mapped = (dir?.profiles ?? []).map(profile => ({
        id: profile.model,
        label: profile.model,
        profileId: profile.id,
        provider: profile.name,
      }));
      setLocalModels(mapped);
    } catch {
      // Keep catalog merged with availability/fallbacks.
    } finally {
      setLoadingModels(false);
    }
  }

  useEffect(() => {
    void refreshModels();
  }, []);

  const options = useMemo(
    () => mergeModelCatalog(availability?.models, localModels, draft.route),
    [availability?.models, localModels, draft.route],
  );

  const dirty = !sameOptimizerSettings(draft, saved);
  const promptText = draft.optimizerPrompt || DEFAULT_OPTIMIZER_PROMPT;
  const fewShotText = draft.optimizerFewShot || DEFAULT_OPTIMIZER_FEW_SHOT;
  const templateCustomized = !isDefaultOptimizerPrompt(draft.optimizerPrompt) || !isDefaultOptimizerFewShot(draft.optimizerFewShot);

  function save() {
    try {
      const stored = saveOptimizerSettings(draft);
      baselineRef.current = stored;
      setDraft(stored);
      setStatusMessage({ text: '已保存提示词优化设置。' });
    } catch (cause) {
      setStatusMessage({
        text: cause instanceof Error ? cause.message : '保存失败，请检查浏览器存储空间后重试。',
        error: true,
      });
    }
  }

  function discard() {
    setDraft(saved);
    setStatusMessage(null);
  }

  function addFewShot() {
    if (draft.fewShots.length >= MAX_FEW_SHOTS) return;
    setDraft(current => ({
      ...current,
      fewShots: [
        ...current.fewShots,
        {
          id: `few-shot-${Date.now()}-${current.fewShots.length + 1}`,
          type: 'rewrite',
          enabled: true,
          input: '',
          output: '',
        },
      ],
    }));
  }

  return (
    <div className="dsh-pfm-settings-page" aria-label="提示词优化设置">
      <header className="dsh-pfm-settings-panel-header">
        <div className="dsh-pfm-settings-head-text">
          <h2 className="dsh-pfm-settings-name">提示词优化 · 嘴替</h2>
          <p className="dsh-pfm-settings-description">
            把输入框中的简短草稿改写得更清晰、具体、便于 Agent 直接执行，保留原始意图与提交控制权（按 Ctrl+Z / Ctrl+Y 可撤销/重做）。
          </p>
        </div>
        {dirty && <span className="dsh-pfm-settings-pending">未保存</span>}
      </header>

      <div className="dsh-pfm-settings-panel-body">
        <div className="dsh-pfm-settings-section-title">模型路由</div>
        <div className="dsh-pfm-settings-row">
          <div className="dsh-pfm-settings-copy">
            <span className="dsh-pfm-settings-label">使用哪个模型</span>
            <span className="dsh-pfm-settings-hint">
              {draft.route === null
                ? '默认跟随当前对话框所选模型，切换 DeepSeek 模型后自动同步。'
                : '每次点击优化提示词均固定使用所选模型，不受输入框切换影响。'}
            </span>
          </div>
          <div className="dsh-pfm-settings-model-control">
            <div className="dsh-pfm-settings-choices">
              <label className="dsh-pfm-settings-choice" data-selected={String(draft.route === null)}>
                <input
                  type="radio"
                  name="dsh-pfm-model-route"
                  checked={draft.route === null}
                  onChange={() => setDraft({ ...draft, route: null })}
                />
                <strong>和当前会话一致（推荐）</strong>
                <small>实时跟随输入框所选模型</small>
              </label>
              <label className="dsh-pfm-settings-choice" data-selected={String(draft.route !== null)}>
                <input
                  type="radio"
                  name="dsh-pfm-model-route"
                  checked={draft.route !== null}
                  onChange={() => setDraft({ ...draft, route: draft.route || options[0]?.id || DEFAULT_MODEL_ID })}
                />
                <strong>始终使用指定模型</strong>
                <small>为提示词改写指定固定模型</small>
              </label>
            </div>
            {draft.route !== null && (
              <div className="dsh-pfm-settings-model-bar">
                <select
                  className="dsh-pfm-settings-select"
                  aria-label="指定优化模型"
                  value={draft.route}
                  onChange={event => setDraft({ ...draft, route: event.target.value })}
                >
                  {options.map(option => (
                    <option key={option.id} value={option.id}>
                      {option.provider ? `${option.provider} · ${option.label}` : option.label}
                    </option>
                  ))}
                </select>
                {window.modelApi?.list && (
                  <button
                    type="button"
                    className="dsh-pfm-settings-button"
                    disabled={loadingModels}
                    onClick={() => void refreshModels()}
                  >
                    {loadingModels ? '刷新中…' : '刷新模型'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="dsh-pfm-settings-section-title">生成速度与高级限制</div>
        <div className="dsh-pfm-settings-row">
          <div className="dsh-pfm-settings-copy">
            <span className="dsh-pfm-settings-label">生成方式</span>
            <span className="dsh-pfm-settings-hint">默认使用“最快（不思考）”实现秒级改写；仅复杂需求时可提高档位。</span>
          </div>
          <select
            className="dsh-pfm-settings-select"
            aria-label="提示词优化生成方式"
            value={draft.reasoningEffort}
            onChange={event => setDraft({
              ...draft,
              reasoningEffort: event.target.value as PromptOptimizerReasoningEffort,
            })}
          >
            {REASONING_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>

        <details className="dsh-pfm-settings-advanced">
          <summary className="dsh-pfm-settings-advanced-toggle">高级设置</summary>
          <div className="dsh-pfm-settings-advanced-body">
            <div className="dsh-pfm-settings-row">
              <div className="dsh-pfm-settings-copy">
                <span className="dsh-pfm-settings-label">最大输出 Token</span>
                <span className="dsh-pfm-settings-hint">单次优化返回内容的最大长度（64 – 8192）</span>
              </div>
              <input
                type="number"
                min={64}
                max={8192}
                className="dsh-pfm-settings-input dsh-pfm-settings-number"
                aria-label="最大输出 Token"
                value={draft.maxOutputTokens}
                onChange={event => {
                  const val = Number(event.target.value);
                  setDraft({ ...draft, maxOutputTokens: Number.isFinite(val) ? val : DEFAULT_OPTIMIZER_SETTINGS.maxOutputTokens });
                }}
              />
            </div>
            <div className="dsh-pfm-settings-row">
              <div className="dsh-pfm-settings-copy">
                <span className="dsh-pfm-settings-label">请求超时（秒）</span>
                <span className="dsh-pfm-settings-hint">超过此时限自动终止请求（3 – 180 秒）</span>
              </div>
              <input
                type="number"
                min={3}
                max={180}
                className="dsh-pfm-settings-input dsh-pfm-settings-number"
                aria-label="请求超时秒数"
                value={Math.round(draft.timeoutMs / 1000)}
                onChange={event => {
                  const sec = Number(event.target.value);
                  setDraft({
                    ...draft,
                    timeoutMs: Number.isFinite(sec) ? Math.min(180_000, Math.max(3000, Math.round(sec * 1000))) : DEFAULT_OPTIMIZER_SETTINGS.timeoutMs,
                  });
                }}
              />
            </div>
          </div>
        </details>

        <section className="dsh-pfm-settings-fewshots">
          <div className="dsh-pfm-settings-fewshots-header">
            <span className="dsh-pfm-settings-fewshots-title">默认优化提示词模板</span>
            <span className="dsh-pfm-settings-badge" data-custom={String(templateCustomized)}>
              {templateCustomized ? '已自定义' : '官方默认'}
            </span>
          </div>
          <p className="dsh-pfm-settings-hint">
            模板拆分为规则本体与示例段两部分，可独立修改或恢复默认；保留 {'${key_name}'} 占位符与原语言约束以确保输出直接可用。
          </p>

          <div className="dsh-pfm-settings-fewshot-field">
            <div className="dsh-pfm-settings-fewshots-header">
              <span className="dsh-pfm-settings-label">提示词规则（&lt;identity&gt; 至 &lt;/output_format&gt;）</span>
              <button
                type="button"
                className="dsh-pfm-settings-button"
                disabled={isDefaultOptimizerPrompt(draft.optimizerPrompt)}
                onClick={() => setDraft({ ...draft, optimizerPrompt: '' })}
              >
                恢复默认
              </button>
            </div>
            <textarea
              className="dsh-pfm-settings-textarea dsh-pfm-settings-template"
              rows={10}
              spellCheck={false}
              aria-label="优化提示词规则模板"
              value={promptText}
              onChange={event => setDraft({ ...draft, optimizerPrompt: event.target.value })}
            />
          </div>

          <div className="dsh-pfm-settings-fewshot-field">
            <div className="dsh-pfm-settings-fewshots-header">
              <span className="dsh-pfm-settings-label">模板示例（&lt;example&gt; 至 &lt;/example&gt;）</span>
              <div className="dsh-pfm-settings-fewshot-controls">
                <button
                  type="button"
                  className="dsh-pfm-settings-button"
                  disabled={isDefaultOptimizerFewShot(draft.optimizerFewShot)}
                  onClick={() => setDraft({ ...draft, optimizerFewShot: '' })}
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  className="dsh-pfm-settings-button"
                  disabled={!templateCustomized}
                  onClick={() => setDraft({ ...draft, optimizerPrompt: '', optimizerFewShot: '' })}
                >
                  全部恢复默认
                </button>
              </div>
            </div>
            <textarea
              className="dsh-pfm-settings-textarea dsh-pfm-settings-template"
              rows={8}
              spellCheck={false}
              aria-label="优化提示词示例模板"
              value={fewShotText}
              onChange={event => setDraft({ ...draft, optimizerFewShot: event.target.value })}
            />
          </div>
        </section>

        <section className="dsh-pfm-settings-fewshots">
          <div className="dsh-pfm-settings-fewshots-header">
            <span className="dsh-pfm-settings-fewshots-title">
              Few-shot 自定义示例（{draft.fewShots.length}/{MAX_FEW_SHOTS} · 已含 {DEFAULT_FEW_SHOT_LIBRARY.length} 条内置示例参考）
            </span>
            <button
              type="button"
              className="dsh-pfm-settings-button"
              disabled={draft.fewShots.length >= MAX_FEW_SHOTS}
              onClick={addFewShot}
            >
              添加示例
            </button>
          </div>
          <p className="dsh-pfm-settings-hint">
            为团队常见排障习惯添加“原始提示词 → 优化后提示词”示例（最多 16 条），启用后会附加到优化上下文中。
          </p>

          {draft.fewShots.map((shot, index) => {
            const field = shot.type === 'rewrite' ? 'input' : 'hint';
            return (
              <div key={shot.id} className="dsh-pfm-settings-fewshot">
                <span className="dsh-pfm-settings-label">示例 {index + 1}</span>
                <div className="dsh-pfm-settings-fewshot-controls">
                  <select
                    className="dsh-pfm-settings-select dsh-pfm-settings-select--compact"
                    aria-label={`示例 ${index + 1} 类型`}
                    value={shot.type}
                    onChange={event => {
                      const nextType = event.target.value === 'task' ? 'task' : 'rewrite';
                      const text = shot[field] || '';
                      setDraft({
                        ...draft,
                        fewShots: draft.fewShots.map((item, i) => i === index
                          ? { ...item, type: nextType, ...(nextType === 'rewrite' ? { input: text, hint: undefined } : { hint: text, input: undefined }) }
                          : item),
                      });
                    }}
                  >
                    <option value="rewrite">提示词改写</option>
                    <option value="task">任务提示</option>
                  </select>
                  <label className="dsh-pfm-switch" title="启用此示例">
                    <input
                      type="checkbox"
                      checked={shot.enabled}
                      aria-label={`启用示例 ${index + 1}`}
                      onChange={event => setDraft({
                        ...draft,
                        fewShots: draft.fewShots.map((item, i) => i === index ? { ...item, enabled: event.target.checked } : item),
                      })}
                    />
                    <span />
                  </label>
                  <button
                    type="button"
                    className="dsh-pfm-settings-button"
                    onClick={() => setDraft({
                      ...draft,
                      fewShots: draft.fewShots.filter((_, i) => i !== index),
                    })}
                  >
                    删除
                  </button>
                </div>

                <label className="dsh-pfm-settings-fewshot-field">
                  <span className="dsh-pfm-settings-label">{shot.type === 'rewrite' ? '原始提示词' : '宽泛任务提示'}</span>
                  <textarea
                    className="dsh-pfm-settings-textarea"
                    rows={2}
                    maxLength={8192}
                    placeholder="例如：帮我查一下 order-api 为啥挂了"
                    value={shot[field] ?? ''}
                    onChange={event => setDraft({
                      ...draft,
                      fewShots: draft.fewShots.map((item, i) => i === index ? { ...item, [field]: event.target.value } : item),
                    })}
                  />
                </label>

                <label className="dsh-pfm-settings-fewshot-field">
                  <span className="dsh-pfm-settings-label">期望优化结果</span>
                  <textarea
                    className="dsh-pfm-settings-textarea"
                    rows={3}
                    maxLength={16384}
                    placeholder="例如：全面排查 order-api 的就绪状态、近期告警事件和容器日志，定位异常根因并给出只读验证结论。"
                    value={shot.output}
                    onChange={event => setDraft({
                      ...draft,
                      fewShots: draft.fewShots.map((item, i) => i === index ? { ...item, output: event.target.value } : item),
                    })}
                  />
                </label>
              </div>
            );
          })}
        </section>

        <footer className="dsh-pfm-settings-footer">
          <span className="dsh-pfm-settings-status" data-error={String(Boolean(statusMessage?.error))} role="status">
            {statusMessage?.text ?? ''}
          </span>
          <Button type="button" disabled={!dirty} onClick={discard}>放弃</Button>
          <Button type="button" variant="primary" disabled={!dirty} onClick={save}>保存</Button>
        </footer>
      </div>
    </div>
  );
}
