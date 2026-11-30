import { Copy, Ellipsis } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function SessionHistoryMenu({ sessionId, onFeedback }: {
  sessionId: string;
  onFeedback: (message: string) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const item = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ top: number; right: number; above: boolean }>();
  const open = Boolean(anchor);

  function toggle() {
    if (open) {
      setAnchor(undefined);
      return;
    }
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    onFeedback('');
    const above = window.innerHeight - rect.bottom < 64 && rect.top > 64;
    setAnchor({ top: above ? rect.top - 4 : rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right), above });
  }

  useEffect(() => {
    if (!open) return;
    item.current?.focus({ preventScroll: true });
    const dismiss = () => {
      if (menu.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
      setAnchor(undefined);
    };
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !trigger.current?.contains(target) && !menu.current?.contains(target)) {
        setAnchor(undefined);
      }
    };
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
      document.removeEventListener('pointerdown', outside);
    };
  }, [open]);

  function close() {
    setAnchor(undefined);
    trigger.current?.focus({ preventScroll: true });
  }

  async function copy() {
    close();
    try {
      await navigator.clipboard.writeText(sessionId);
      onFeedback('已复制会话 ID');
    } catch {
      onFeedback('复制失败，请重试');
    }
  }

  return <>
    <button type="button" ref={trigger} className="icon-button session-history-more" title="更多" aria-label="更多"
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        if (open) item.current?.focus();
        else toggle();
      }}><Ellipsis size={16} /></button>
    {anchor && createPortal(
      <div ref={menu} id={id} role="menu" aria-label="会话操作" className="session-history-menu"
        data-above={anchor.above} style={{ top: anchor.top, right: anchor.right }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
          if (event.key === 'Tab') close();
          if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) event.preventDefault();
        }}>
        <button type="button" role="menuitem" tabIndex={-1} ref={item} onClick={() => void copy()}>
          <Copy size={14} />复制会话 ID
        </button>
      </div>, document.body)}
  </>;
}
