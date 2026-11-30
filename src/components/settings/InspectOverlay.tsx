import { useEffect, useState } from 'react';
import { inspectEnabled, setInspectEnabled, useInspectEnabled } from './inspectPreference';
import './inspect.css';

interface Fiber {
  type?: unknown;
  return?: Fiber | null;
}

function componentChain(el: Element) {
  const key = Object.keys(el).find(name => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'));
  let fiber = key ? Reflect.get(el, key) as Fiber | null : null;
  const names: string[] = [];
  for (let depth = 0; fiber && depth < 200 && names.length < 6; depth++, fiber = fiber.return ?? null) {
    const type = fiber.type;
    if (typeof type !== 'function' && (typeof type !== 'object' || !type)) continue;
    const name: unknown = Reflect.get(type, 'displayName') || Reflect.get(type, 'name');
    if (typeof name === 'string' && !names.includes(name)) names.push(name);
  }
  return names;
}

function selectorPath(el: Element) {
  const parts: string[] = [];
  for (let node: Element | null = el; node && node !== document.body && parts.length < 4; node = node.parentElement) {
    const suffix = node.id ? '#' + CSS.escape(node.id)
      : Array.from(node.classList).slice(0, 3).map(name => '.' + CSS.escape(name)).join('');
    parts.unshift(node.tagName.toLowerCase() + suffix);
  }
  return parts.join(' > ') || el.tagName.toLowerCase();
}

const n = (value: number) => Math.round(value * 10) / 10;

function describe(el: Element) {
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const chain = componentChain(el);
  const title = chain.find(name => !name.startsWith('Primitive')) ?? chain[0] ?? el.tagName.toLowerCase();
  const facts = [
    ['组件链', chain.join(' ← ') || '原生 DOM 元素'],
    ['选择器', selectorPath(el)],
    ['边框位置', `x ${n(rect.left)} · y ${n(rect.top)} · w ${n(rect.width)} · h ${n(rect.height)}`],
    ['内边距', style.padding],
    ['字号 / 行高', `${style.fontSize} / ${style.lineHeight} · 字重 ${style.fontWeight}`],
    ['背景 / 圆角', `${style.backgroundColor} · ${style.borderRadius}`],
    ['间距 gap', style.gap],
  ];
  return { el, title, rect, facts };
}

function targetOf(event: Event) {
  const target = event.target;
  return target instanceof Element && !target.closest('.cx-inspect, [data-inspect-controls]') ? target : null;
}

function ElementPicker() {
  const [hovered, setHovered] = useState<Element | null>(null);
  const [pinned, setPinned] = useState<Element | null>(null);
  const [copyStatus, setCopyStatus] = useState('复制信息');
  const [, refreshPosition] = useState(0);
  const selected = pinned ?? hovered;
  const info = selected?.isConnected ? describe(selected) : null;

  useEffect(() => {
    const onDown = (event: Event) => {
      if (!targetOf(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onMove = (event: MouseEvent) => setHovered(targetOf(event));
    const onClick = (event: MouseEvent) => {
      const el = targetOf(event);
      if (!el) return;
      event.preventDefault();
      event.stopPropagation();
      setPinned(el);
      setCopyStatus('复制信息');
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  useEffect(() => {
    if (!selected) return;
    const update = () => refreshPosition(value => value + 1);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : undefined;
    observer?.observe(selected);
    window.addEventListener('resize', update);
    document.addEventListener('scroll', update, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      document.removeEventListener('scroll', update, true);
    };
  }, [selected]);

  const copy = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.facts.map(([label, value]) => label + '  ' + value).join('\n'));
      setCopyStatus('已复制');
    } catch {
      setCopyStatus('复制失败，请重试');
    }
  };

  return <div className="cx-inspect">
    <div className="cx-inspect__hint">悬停高亮 · 点击固定 · <kbd>Esc</kbd> 退出
      <button type="button" onClick={() => setInspectEnabled(false)} aria-label="退出元素选取">退出</button>
    </div>
    {info && <>
      <div className="cx-inspect__box" data-pinned={pinned ? 'true' : undefined}
        style={{ left: info.rect.left, top: info.rect.top, width: info.rect.width, height: info.rect.height }} />
      <div className="cx-inspect__label" style={{ left: Math.max(4, Math.min(info.rect.left, innerWidth - 180)), top: Math.max(4, info.rect.top - 26) }}>
        {info.title} · {info.el.tagName.toLowerCase()} · {n(info.rect.width)}×{n(info.rect.height)} · {n(info.rect.left)},{n(info.rect.top)}
      </div>
      {pinned && <section className="cx-inspect__panel" aria-label="组件属性">
        <header className="cx-inspect__panel-head"><strong>{info.title}</strong>
          <button type="button" onClick={() => setPinned(null)}>取消固定</button>
        </header>
        <dl className="cx-inspect__facts">{info.facts.map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}</dl>
        <footer className="cx-inspect__panel-foot">
          <button type="button" onClick={() => void copy()}>{copyStatus}</button>
          <button type="button" onClick={() => setInspectEnabled(false)}>退出检查</button>
        </footer>
      </section>}
    </>}
  </div>;
}

export function InspectOverlay() {
  const active = useInspectEnabled();

  useEffect(() => {
    document.documentElement.dataset.cxInspect = String(active);
    return () => { delete document.documentElement.dataset.cxInspect; };
  }, [active]);

  useEffect(() => {
    const debugWindow = window as Window & { __inspect?: (enabled?: boolean) => void };
    debugWindow.__inspect = (enabled = !inspectEnabled()) => setInspectEnabled(enabled);
    if (new URLSearchParams(window.location.search).get('inspect') === '1') setInspectEnabled(true);
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat) return;
      const shortcut = event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'x';
      if (!shortcut && !(event.key === 'Escape' && inspectEnabled())) return;
      event.preventDefault();
      event.stopPropagation();
      setInspectEnabled(shortcut && !inspectEnabled());
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      delete debugWindow.__inspect;
    };
  }, []);

  return active ? <ElementPicker /> : null;
}
