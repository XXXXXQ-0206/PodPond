import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { avatarPresets, type AvatarPreset, type AvatarState } from '../brand/avatarPresets';
import { avatarRoles, type AvatarRole } from '../brand/avatarRoles';
import { setAvatarPreset, useAvatarPreferences } from '../brand/avatarPreference';
import { DEFAULT_THINKING_LEVEL, THINKING_LEVELS } from '../brand/thinkingLevels';
import { setThinkingLevel, useThinkingLevel } from '../brand/thinkingPreference';
import { PodPondAvatar } from '../brand/PodPondAvatar';
import { ThinkingLogo } from '../brand/ThinkingLogo';
import '../../components/settings/settings.css';

const states: { id: AvatarState; label: string }[] = [
  { id: 'idle', label: '待机' },
  { id: 'thinking', label: '思考' },
  { id: 'alert', label: '告警' },
];

export function BrandSettings() {
  const preferences = useAvatarPreferences();
  const thinkingLevel = useThinkingLevel();
  const [previewState, setPreviewState] = useState<AvatarState>('idle');
  const [saved, setSaved] = useState(true);
  const [thinkingSaved, setThinkingSaved] = useState(true);

  function update(role: AvatarRole, value: string) {
    setSaved(setAvatarPreset(role, value as AvatarPreset));
  }

  function updateThinking(level: (typeof THINKING_LEVELS)[number]['id']) {
    setThinkingSaved(setThinkingLevel(level));
  }

  return <div className="brand-settings" aria-label="品牌与头像">
    <section className="settings-section" aria-labelledby="brand-overview-heading">
      <div className="settings-section-heading"><h2 id="brand-overview-heading">PodPond 角色头像</h2></div>
      <div className="settings-card brand-overview">
        <div className="brand-overview-main">
          <div className="brand-router-preview" data-state={previewState}>
            <PodPondAvatar preset={preferences.router ?? avatarRoles.router.defaultPreset} state={previewState} size={94} />
          </div>
          <div className="brand-overview-copy">
            <strong>一套形象，区分运维角色</strong>
            <p>为调度、排障、审核与值班角色配置独立配色。</p>
            <div className="brand-state-control" role="group" aria-label="头像状态预览">
              {states.map(state => <button type="button" key={state.id} aria-pressed={previewState === state.id}
                onClick={() => setPreviewState(state.id)}>{state.label}</button>)}
            </div>
          </div>
        </div>
        <div className="brand-background-previews" aria-label="浅色和深色背景对比">
          <div className="brand-background-sample light"><PodPondAvatar preset={preferences.router ?? avatarRoles.router.defaultPreset} size={38} /><span>浅色界面</span></div>
          <div className="brand-background-sample dark"><PodPondAvatar preset={preferences.router ?? avatarRoles.router.defaultPreset} size={38} /><span>深色界面</span></div>
        </div>
      </div>
    </section>

    <section className="settings-section" aria-labelledby="brand-thinking-heading">
      <div className="settings-section-heading">
        <h2 id="brand-thinking-heading">思考强度品牌徽章</h2>
        <div className="brand-thinking-actions">
          {!thinkingSaved && <span className="settings-feedback error" role="status">保存失败</span>}
          <button
            type="button"
            className="brand-reset-button"
            aria-label="重置默认思考强度"
            title={thinkingLevel === DEFAULT_THINKING_LEVEL ? '当前已为默认思考强度' : '恢复默认（MID）'}
            disabled={thinkingLevel === DEFAULT_THINKING_LEVEL}
            onClick={() => updateThinking(DEFAULT_THINKING_LEVEL)}
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </div>
      <div className="settings-card brand-thinking-card">
        <div className="brand-thinking-grid" role="radiogroup" aria-label="思考强度形象矩阵">
          {THINKING_LEVELS.map(item => {
            const selected = item.id === thinkingLevel;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={'brand-thinking-tile' + (selected ? ' is-selected' : '')}
                style={{ ['--tile-accent' as string]: item.accent }}
                onClick={() => updateThinking(item.id)}
              >
                <div className="brand-thinking-tile-top">
                  <span className="brand-thinking-code">{item.code}</span>
                  {selected && <span className="brand-thinking-active-dot">默认</span>}
                </div>
                <ThinkingLogo level={item.id} size={48} decorative />
                <div className="brand-thinking-tile-copy">
                  <strong>{item.mascot}</strong>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </section>

    <section className="settings-section" aria-labelledby="brand-palettes-heading">
      <div className="settings-section-heading"><h2 id="brand-palettes-heading">角色色系</h2>
        {!saved && <span className="settings-feedback error" role="status">保存失败，请检查本机存储权限。</span>}
      </div>
      <div className="settings-card brand-role-list">
        {(Object.entries(avatarRoles) as [AvatarRole, (typeof avatarRoles)[AvatarRole]][]).map(([role, definition]) => {
          const selected = preferences[role] ?? definition.defaultPreset;
          const palette = avatarPresets[selected];
          const isDefault = !preferences[role];
          return <div className="brand-role-row" key={role}>
            <div className="brand-role-avatar">
              <PodPondAvatar preset={selected} state={role === 'watchdogAlert' ? 'alert' : 'idle'} size={43} />
            </div>
            <div className="brand-role-description">
              <strong>{definition.label}</strong>
              <span>{palette.name}</span>
            </div>
            <div className="brand-role-colors" aria-label={`${palette.name}色板`}>
              <span className="brand-color-swatch" style={{ background: palette.primary }} title={`主体色 ${palette.primary}`} />
              <span className="brand-color-swatch" style={{ background: palette.belly }} title={`腹部色 ${palette.belly}`} />
            </div>
            <label className="brand-preset-field">
              <span className="sr-only">{definition.label}头像色系</span>
              <select aria-label={`${definition.label}头像色系`} value={selected}
                onChange={event => update(role, event.target.value)}>
                {(Object.entries(avatarPresets) as [AvatarPreset, (typeof avatarPresets)[AvatarPreset]][]).map(([id, preset]) =>
                  <option key={id} value={id}>{preset.name}</option>)}
              </select>
            </label>
            <button type="button" className="brand-reset-button" aria-label={`重置“${definition.label}”色系`}
              title={isDefault ? '当前为默认配色' : '恢复默认配色'} disabled={isDefault}
              onClick={() => update(role, definition.defaultPreset)}><RotateCcw size={14} /></button>
          </div>;
        })}
      </div>
      <p className="brand-storage-note" role="status">{saved ? '头像配色保存在此客户端，并会应用到对应角色。' : '配色尚未写入本机，重试更改后再离开此页。'}</p>
    </section>
    <section className="settings-section" aria-labelledby="brand-principles-heading">
      <div className="settings-section-heading"><h2 id="brand-principles-heading">头像规范</h2></div>
      <div className="settings-card brand-guidelines">
        <div><span className="brand-guideline-mark universal-green" /><strong>统一薄荷绿眼睛</strong><span>所有角色共用，保持家族辨识度。</span></div>
        <div><span className="brand-guideline-mark role-colors" /><strong>配色区分角色</strong><span>主体色和腹部色分别调整，角色身份不随颜色重排。</span></div>
        <div><span className="brand-guideline-mark state-expression" /><strong>状态使用表情</strong><span>待机、思考与告警反馈任务状态，颜色仍用于角色归属。</span></div>
      </div>
    </section>
  </div>;
}
