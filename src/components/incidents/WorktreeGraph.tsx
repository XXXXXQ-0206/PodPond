import { ChevronDown, ChevronUp, Maximize, Maximize2, Minimize2, Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { GRAPH_PADDING, layoutWorktreeGraph, routeLayoutEdges, type WorktreeGraphBox } from './worktreeGraphLayout';
import './worktree-graph.css';

export interface WorktreeGraphNode {
  id: string;
  parentId?: string;
  kind: 'router' | 'thread' | 'agent';
  title: string;
  meta: string;
  summary?: string;
  status: string;
  statusLabel: string;
  threadId?: string;
  agentId?: string;
  hasChildren?: boolean;
  expanded?: boolean;
  selected?: boolean;
}

interface Props {
  nodes: readonly WorktreeGraphNode[];
  emptyMessage: string;
  onSelect: (threadId: string) => void;
  onSelectAgent: (threadId: string, agentId: string) => void;
  onToggle: (id: string) => void;
}

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2;
const FIT_INSET = 12;
const CONTROLS_HEIGHT = 44;
const FIXED_GRAPH_WIDTH = 360;
const LAYOUT_TRANSITION_MS = 280;

type GraphLayout = ReturnType<typeof layoutWorktreeGraph>;

function lerpBox(a: WorktreeGraphBox, b: WorktreeGraphBox, p: number): WorktreeGraphBox {
  return {
    x: a.x + (b.x - a.x) * p,
    y: a.y + (b.y - a.y) * p,
    width: a.width + (b.width - a.width) * p,
    height: a.height + (b.height - a.height) * p,
  };
}

function sameBox(a: WorktreeGraphBox | undefined, b: WorktreeGraphBox | undefined): boolean {
  if (!a || !b) return false;
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

function useSynchronizedGraphLayout(targetLayout: GraphLayout): GraphLayout {
  const [rendered, setRendered] = useState<GraphLayout>(targetLayout);
  const mountedRef = useRef(false);
  const currentRef = useRef<GraphLayout>(targetLayout);
  const rafRef = useRef<number>(0);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      currentRef.current = targetLayout;
      return;
    }

    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }

    const reducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const prev = currentRef.current;
    let needsTween = false;
    if (!reducedMotion && typeof requestAnimationFrame === 'function') {
      for (const [id, box] of targetLayout.boxes) {
        const oldBox = prev.boxes.get(id);
        if (oldBox && !sameBox(oldBox, box)) {
          needsTween = true;
          break;
        }
      }
      if (!needsTween && (Math.abs(prev.width - targetLayout.width) >= 0.5 || Math.abs(prev.height - targetLayout.height) >= 0.5)) {
        needsTween = prev.boxes.size > 0;
      }
    }

    if (!needsTween) {
      const id = requestAnimationFrame(() => {
        currentRef.current = targetLayout;
        setRendered(targetLayout);
      });
      rafRef.current = id;
      return () => cancelAnimationFrame(id);
    }

    const fromBoxes = new Map<string, WorktreeGraphBox>();
    for (const [id, toBox] of targetLayout.boxes) {
      const existing = prev.boxes.get(id);
      if (existing) {
        fromBoxes.set(id, existing);
        continue;
      }
      const parentId = targetLayout.parents.get(id);
      const parentPrev = parentId ? prev.boxes.get(parentId) : undefined;
      const parentTo = parentId ? targetLayout.boxes.get(parentId) : undefined;
      if (parentPrev && parentTo) {
        fromBoxes.set(id, {
          ...toBox,
          x: toBox.x + (parentPrev.x - parentTo.x),
          y: toBox.y + (parentPrev.y - parentTo.y),
        });
      } else {
        fromBoxes.set(id, toBox);
      }
    }
    const fromWidth = prev.width;
    const fromHeight = prev.height;
    const startMs = performance.now();

    const step = (now: number) => {
      const elapsed = Math.max(0, now - startMs);
      const raw = Math.min(1, elapsed / LAYOUT_TRANSITION_MS);
      const eased = 1 - Math.pow(1 - raw, 3);
      if (raw >= 1) {
        currentRef.current = targetLayout;
        setRendered(targetLayout);
        rafRef.current = 0;
        return;
      }
      const boxes = new Map<string, WorktreeGraphBox>();
      for (const [id, toBox] of targetLayout.boxes) {
        const fromBox = fromBoxes.get(id) ?? toBox;
        boxes.set(id, lerpBox(fromBox, toBox, eased));
      }
      const routed = routeLayoutEdges(boxes, targetLayout.edgeSpecs);
      const nextLayout: GraphLayout = {
        ...targetLayout,
        boxes,
        edges: routed.edges,
        trunks: routed.trunks,
        width: fromWidth + (targetLayout.width - fromWidth) * eased,
        height: fromHeight + (targetLayout.height - fromHeight) * eased,
      };
      currentRef.current = nextLayout;
      setRendered(nextLayout);
      rafRef.current = requestAnimationFrame(step);
    };

    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [targetLayout]);

  return rendered;
}

function statusTone(status: string) {
  if (['pending_approval', 'waiting_for_relay', 'waiting_for_cluster', 'retrying', 'observation_unavailable'].includes(status)) return 'pending';
  if (status === 'running' || status === 'verifying') return 'running';
  if (['resolved', 'completed', 'healthy', 'health_verified'].includes(status)) return 'complete';
  if (['failed', 'diagnosis_failed', 'verification_failed'].includes(status)) return 'failed';
  return 'queued';
}

export function WorktreeGraph({ nodes, emptyMessage, onSelect, onSelectAgent, onToggle }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoomOverride, setZoomOverride] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);

  const compact = viewport.width > 0 && viewport.width < 320;
  const layoutWidth = expanded ? (viewport.width || 720) : FIXED_GRAPH_WIDTH;
  const layoutNodes = useMemo(() => nodes.map(node => ({
    id: node.id,
    parentId: node.parentId,
    height: (node.summary && !compact) ? 96 : (node.kind === 'router' ? 84 : 72),
  })), [nodes, compact]);
  const targetLayout = useMemo(() => layoutWorktreeGraph(layoutNodes, layoutWidth), [layoutNodes, layoutWidth]);
  const layout = useSynchronizedGraphLayout(targetLayout);

  const effectiveViewportWidth = viewport.width || FIXED_GRAPH_WIDTH;
  const effectiveViewportHeight = viewport.height || 440;
  const contentWidth = Math.max(1, layout.width - GRAPH_PADDING * 2);
  const usableWidth = Math.max(120, effectiveViewportWidth - FIT_INSET * 2);
  const usableHeight = Math.max(120, effectiveViewportHeight - CONTROLS_HEIGHT - FIT_INSET);

  const readingScale = Math.max(0.01, Math.min(1, usableWidth / layout.width));
  const fitScale = Math.max(0.01, Math.min(readingScale, usableHeight / Math.max(1, layout.height)));
  const maxAllowedScale = expanded
    ? MAX_ZOOM
    : Math.max(readingScale, Math.min(MAX_ZOOM, usableWidth / Math.max(1, contentWidth)));
  const scale = zoomOverride === null
    ? readingScale
    : Math.max(Math.min(MIN_ZOOM, fitScale), Math.min(maxAllowedScale, zoomOverride));

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const measure = () => {
      setViewport({
        width: scroller.clientWidth || FIXED_GRAPH_WIDTH,
        height: scroller.clientHeight || 440,
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!expanded) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setZoomOverride(null);
        setExpanded(false);
      }
    }
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [expanded]);

  function zoomBy(factor: number) {
    setZoomOverride(current => {
      const base = current ?? readingScale;
      return Math.max(Math.min(MIN_ZOOM, fitScale), Math.min(maxAllowedScale, base * factor));
    });
  }

  function fit() {
    setZoomOverride(fitScale);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  const stageWidth = Math.max(1, Math.round(layout.width * scale));
  const stageHeight = Math.max(1, Math.round(layout.height * scale));
  const isEmpty = nodes.length === 1 && nodes[0]?.kind === 'router';

  return <div className={'worktree-graph' + (expanded ? ' is-expanded' : '')}>
    <div
      ref={scrollRef}
      className="wg-canvas wg-scroll"
      role="group"
      aria-label="子智能体关系图"
      onDoubleClick={event => {
        if (!(event.target instanceof Element && event.target.closest('.wg-node-wrap, .wg-controls'))) fit();
      }}
    >
      <div className="wg-stage" style={{ width: stageWidth, height: stageHeight }}>
        <div
          className="wg-canvas-inner"
          data-compact={compact}
          style={{
            width: layout.width,
            height: layout.height,
            transform: `scale(${scale})`,
          }}
        >
          <svg className="wg-edges" width={layout.width} height={layout.height} aria-hidden="true">
            {[...layout.trunks].map(([id, path]) => <path key={'trunk:' + id} pathLength={1} className="wg-edge wg-edge-trunk" d={path} />)}
            {nodes.map(node => {
              const path = layout.edges.get(node.id);
              return path && <path key={node.id} pathLength={1} className={'wg-edge wg-edge-' + node.kind} d={path} />;
            })}
          </svg>
          {nodes.map(node => {
            const box = layout.boxes.get(node.id);
            if (!box) return null;
            return <GraphNode key={node.id} node={node} box={box} onToggle={onToggle} onActivate={() => {
              if (expanded) {
                setZoomOverride(null);
                setExpanded(false);
              }
              if (node.kind === 'thread' && node.threadId) onSelect(node.threadId);
              if (node.kind === 'agent' && node.threadId && node.agentId) onSelectAgent(node.threadId, node.agentId);
            }} />;
          })}
        </div>
      </div>
      {isEmpty && emptyMessage && <div className="wg-empty">{emptyMessage}</div>}
    </div>
    <div className="wg-controls" data-graph-controls>
      <button type="button" aria-label="缩小关系图" title="缩小" onClick={() => zoomBy(1 / 1.2)}><Minus size={13} /></button>
      <span aria-live="off">{Math.round(scale * 100)}%</span>
      <button type="button" aria-label="放大关系图" title="放大" onClick={() => zoomBy(1.2)}><Plus size={13} /></button>
      <button type="button" aria-label="适应画布" title="适应画布" onClick={fit}><Maximize size={13} /></button>
      <button type="button" aria-label={expanded ? '收起关系图' : '展开关系图'} title={expanded ? '收起关系图' : '展开关系图'}
        aria-pressed={expanded} onClick={() => { setZoomOverride(null); setExpanded(value => !value); }}>
        {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
      </button>
    </div>
  </div>;
}

function GraphNode({ node, box, onActivate, onToggle }: {
  node: WorktreeGraphNode;
  box: WorktreeGraphBox;
  onActivate: () => void;
  onToggle: (id: string) => void;
}) {
  const tone = statusTone(node.status);
  const style = { left: box.x, top: box.y, width: box.width, height: box.height };
  const content = <>
    <span className="wg-card-heading">
      <span className={'wg-status-dot ' + tone} aria-hidden="true" />
      <span className="wg-kind">{node.kind === 'router' ? '主控 Agent' : node.kind === 'thread' ? '故障事务' : '子智能体'}</span>
      {node.kind !== 'router' && <span className={'wg-status-text ' + tone}>{node.statusLabel}</span>}
    </span>
    <strong className="wg-title">{node.title}</strong>
    {node.meta && <span className="wg-meta">{node.meta}</span>}
    {node.summary && <span className="wg-summary">{node.summary}</span>}
    {node.kind === 'router' && <span className="wg-router-status">{node.statusLabel}</span>}
  </>;

  return <div className={'wg-node-wrap ' + node.kind} style={style}>
    {node.kind === 'router'
      ? <div className="wg-node wg-router-node" aria-label={node.title}>{content}</div>
      : <button type="button" tabIndex={-1} className={'wg-node ' + (node.selected ? 'is-selected' : '')}
        aria-label={`${node.title}，${node.statusLabel}`} aria-pressed={node.selected}
        title={[node.title, node.meta, node.summary, node.statusLabel].filter(Boolean).join(' · ')}
        onClick={onActivate}>{content}</button>}
    {node.hasChildren && <button type="button" className="wg-disclosure"
      aria-label={`${node.expanded ? '收起' : '展开'} ${node.title}`} aria-expanded={node.expanded}
      onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onToggle(node.id); }}>
      {node.expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
    </button>}
  </div>;
}
