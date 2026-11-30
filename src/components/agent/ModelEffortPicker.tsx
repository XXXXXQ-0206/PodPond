import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import type { RelayModelOption, ThinkingLevel } from '../../types/domain';
import { ThinkingLogo } from '../brand/ThinkingLogo';
import { MAX_THINKING_LEVEL, THINKING_LEVEL_IDS } from '../brand/thinkingLevels';

interface ModelEffortPickerProps {
  model: string;
  models: readonly RelayModelOption[];
  effort: ThinkingLevel;
  open: boolean;
  disabled?: boolean;
  onToggleOpen: () => void;
  onClose: () => void;
  onSelectEffort: (next: ThinkingLevel) => void;
  onSelectModel: (modelId: string) => void;
}

export function ModelEffortPicker({
  model,
  models,
  effort,
  open,
  disabled = false,
  onToggleOpen,
  onClose,
  onSelectEffort,
  onSelectModel,
}: ModelEffortPickerProps) {
  const [expanded, setExpanded] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) setExpanded(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: globalThis.PointerEvent) {
      const target = event.target as Node | null;
      if (anchorRef.current && target && anchorRef.current.contains(target)) return;
      onCloseRef.current();
    }
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') onCloseRef.current();
    }
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  const rawIndex = THINKING_LEVEL_IDS.indexOf(effort);
  const effortIndex = rawIndex >= 0 ? rawIndex : THINKING_LEVEL_IDS.indexOf('mid');
  const maxIndex = THINKING_LEVEL_IDS.length - 1;
  const ratio = maxIndex > 0 ? effortIndex / maxIndex : 0;
  const thumbLeft = `calc((100% - 26px) * ${ratio})`;
  const rangeWidth = `calc((100% - 26px) * ${ratio} + 26px)`;

  function pickIndexFromClientX(clientX: number): number {
    const el = sliderRef.current;
    if (!el) return effortIndex;
    const rect = el.getBoundingClientRect();
    const usable = Math.max(1, rect.width - 26);
    const progress = Math.min(1, Math.max(0, (clientX - (rect.left + 13)) / usable));
    return Math.round(progress * maxIndex);
  }

  function applyIndex(index: number) {
    const clamped = Math.min(maxIndex, Math.max(0, index));
    const next = THINKING_LEVEL_IDS[clamped];
    if (next && next !== effort) onSelectEffort(next);
  }

  function handleSliderPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled) return;
    event.preventDefault();
    draggingRef.current = true;
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    applyIndex(pickIndexFromClientX(event.clientX));
  }

  function handleSliderPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current || disabled) return;
    applyIndex(pickIndexFromClientX(event.clientX));
  }

  function handleSliderPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  function handleSliderKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      applyIndex(effortIndex - 1);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      applyIndex(effortIndex + 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      applyIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      applyIndex(maxIndex);
    }
  }

  return (
    <div ref={anchorRef} className="cx-mp-anchor">
      <button
        type="button"
        className={'cx-chip cx-chip--model' + (open ? ' is-open' : '')}
        data-codex-intelligence-trigger="true"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${model} ${effort}`}
        disabled={disabled}
        onClick={onToggleOpen}
      >
        <ThinkingLogo level={effort} size={15} />
        <span className="cx-chip__value cx-chip__value--model">{model}</span>
        <span className="cx-chip__effort cx-effort">
          <span
            key={effort}
            className="cx-effort__text"
            data-active="true"
            data-max-effort={effort === MAX_THINKING_LEVEL}
          >
            {effort}
          </span>
        </span>
        <ChevronDown size={13} className="cx-chip__chevron" />
      </button>

      {open && (
        <div
          className="cx-overlay cx-mp"
          role="menu"
          aria-orientation="vertical"
          aria-label="model-and-effort"
          data-codex-model-picker="true"
          tabIndex={-1}
        >
          <div className="cx-mp__menu" data-expanded={expanded}>
            <div className="cx-mp__panel">
              <div className="cx-mp__controls">
                <button
                  type="button"
                  role="menuitem"
                  aria-expanded={expanded}
                  className="cx-mp__toggle"
                  data-model-picker-view-toggle="true"
                  onClick={() => setExpanded(prev => !prev)}
                >
                  <span className="cx-mp__toggle-content">
                    <span className="cx-mp__model-label">{model}</span>
                    <span
                      className="cx-mp__effort-label"
                      data-maximum={effort === MAX_THINKING_LEVEL ? 'true' : undefined}
                    >
                      {effort}
                    </span>
                    <ChevronRight className="cx-mp__toggle-icon" size={15} />
                  </span>
                </button>
              </div>

              <div className="cx-mp__simple">
                <span className="cx-mp__simple-badge" aria-hidden="true">
                  <ThinkingLogo level={effort} size={22} />
                </span>
                <div
                  ref={sliderRef}
                  role="slider"
                  tabIndex={0}
                  aria-label="effort"
                  aria-keyshortcuts="ArrowLeft ArrowRight"
                  aria-valuemin={0}
                  aria-valuemax={maxIndex}
                  aria-valuenow={effortIndex}
                  aria-valuetext={effort}
                  className="cx-mp__slider"
                  onPointerDown={handleSliderPointerDown}
                  onPointerMove={handleSliderPointerMove}
                  onPointerUp={handleSliderPointerUp}
                  onPointerCancel={handleSliderPointerUp}
                  onKeyDown={handleSliderKeyDown}
                >
                  <div className="cx-mp__slider-track">
                    <div className="cx-mp__slider-range" style={{ width: rangeWidth }} />
                  </div>
                  <div className="cx-mp__slider-thumb" style={{ left: thumbLeft }} />
                </div>
              </div>

              <div className="cx-mp__list" data-active={expanded}>
                {models.map(option => {
                  const selected = option.id === model;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className="cx-mp__item"
                      onClick={() => {
                        onSelectModel(option.id);
                        setExpanded(false);
                        onClose();
                      }}
                    >
                      <span className="cx-mp__item-label">{option.label}</span>
                      {selected && <Check aria-hidden className="cx-mp__item-check" size={15} />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
