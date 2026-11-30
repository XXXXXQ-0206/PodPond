import { describe, expect, it } from 'vitest';
import { layoutWorktreeGraph } from './worktreeGraphLayout';

describe('worktree graph layout', () => {
  it('centers siblings under their parent and places descendants below them', () => {
    const layout = layoutWorktreeGraph([
      { id: 'router', height: 92 },
      { id: 'incident-a', parentId: 'router', height: 88 },
      { id: 'incident-b', parentId: 'router', height: 88 },
      { id: 'agent-a', parentId: 'incident-a', height: 82 },
    ], 360);

    const router = layout.boxes.get('router')!;
    const firstIncident = layout.boxes.get('incident-a')!;
    const secondIncident = layout.boxes.get('incident-b')!;
    const agent = layout.boxes.get('agent-a')!;
    expect(firstIncident.y).toBeGreaterThan(router.y + router.height);
    expect(agent.y).toBeGreaterThan(firstIncident.y + firstIncident.height);
    expect(firstIncident.x).toBeLessThan(secondIncident.x);
    expect(firstIncident.y).toBe(secondIncident.y);
    expect(router.x).toBe((firstIncident.x + secondIncident.x) / 2);
  });

  it('returns an empty padded extent for an empty team', () => {
    expect(layoutWorktreeGraph([], 300)).toMatchObject({ width: 24, height: 24 });
  });

  it('handles a cycle without losing nodes or assigning duplicate boxes', () => {
    const layout = layoutWorktreeGraph([
      { id: 'a', parentId: 'b', height: 80 },
      { id: 'b', parentId: 'a', height: 80 },
    ], 300);
    expect(layout.boxes.size).toBe(2);
    expect(layout.boxes.get('a')).toBeDefined();
    expect(layout.boxes.get('b')).toBeDefined();
    expect(layout.parents.get('a')).toBeUndefined();
  });

  it('uses a single column in a 245px panel and wraps below the entire branch', () => {
    const layout = layoutWorktreeGraph([
      { id: 'router', height: 92 },
      { id: 'oom', parentId: 'router', height: 88 },
      { id: 'lead', parentId: 'oom', height: 82 },
      { id: 'diagnosis', parentId: 'lead', height: 82 },
      { id: 'review', parentId: 'lead', height: 82 },
      { id: 'cpu', parentId: 'router', height: 88 },
      { id: 'redis', parentId: 'router', height: 88 },
    ], 245);

    const review = layout.boxes.get('review')!;
    expect(new Set([...layout.boxes.values()].map(box => box.x)).size).toBe(1);
    expect(review.y).toBeGreaterThan(layout.boxes.get('diagnosis')!.y);
    expect(layout.boxes.get('cpu')!.y).toBeGreaterThan(review.y + review.height);
    expect(layout.boxes.get('redis')!.y).toBeGreaterThan(layout.boxes.get('cpu')!.y);
    expect(layout.width).toBeLessThanOrEqual(245);
  });

  it.each([[360, [2, 2, 2, 1]], [800, [3, 3, 1]]] as const)(
    'wraps seven sibling trees to fit a %ipx canvas', (width, expected) => {
      const siblings = Array.from({ length: 7 }, (_, i) => ({ id: `incident-${i}`, parentId: 'router', height: 72 }));
      const layout = layoutWorktreeGraph([{ id: 'router', height: 72 }, ...siblings], width);
      const rows = new Map<number, number>();
      for (const node of siblings) {
        const y = layout.boxes.get(node.id)!.y;
        rows.set(y, (rows.get(y) ?? 0) + 1);
        expect(layout.edges.has(node.id)).toBe(true);
      }
      expect([...rows.values()]).toEqual(expected);
      expect(layout.width).toBeLessThanOrEqual(width);
    },
  );

  it('routes a wrapped branch smoothly through the left gutter beside a deeper earlier row without overlap', () => {
    const layout = layoutWorktreeGraph([
      { id: 'root', height: 72 },
      { id: 'tall', parentId: 'root', height: 72 },
      { id: 'child', parentId: 'tall', height: 96 },
      { id: 'sibling', parentId: 'root', height: 72 },
      { id: 'last', parentId: 'root', height: 72 },
    ], 360);
    const child = layout.boxes.get('child')!;
    const last = layout.boxes.get('last')!;
    const trunk = layout.trunks.get('root')!;
    const lastPath = layout.edges.get('last')!;
    const curveMatches = [...trunk.matchAll(/C ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+)/g)];
    const sweepEndX = Number(curveMatches[1]?.[5] ?? NaN);
    expect(last.y).toBeGreaterThan(child.y + child.height);
    expect(sweepEndX).toBeLessThan(child.x);
    expect(trunk).not.toMatch(/ [HVL] /);
    expect(lastPath).toMatch(/ C /);
    expect(lastPath).not.toMatch(/ [HVL] /);
    expect(layout.parents.get('last')).toBe('root');
  });

  it('keeps the upstream card connector smooth and perpendicular at both ends', () => {
    const layout = layoutWorktreeGraph([
      { id: 'parent', height: 72 },
      { id: 'child', parentId: 'parent', height: 72 },
    ], 360);
    const parent = layout.boxes.get('parent')!;
    const child = layout.boxes.get('child')!;
    const x = parent.x + parent.width / 2;
    const from = parent.y + parent.height;
    const edge = layout.edges.get('child')!;
    expect(edge).toMatch(new RegExp(`^M ${x} ${from} C ${x} `));
    expect(edge).toMatch(new RegExp(` ${x} [\\d.]+ ${x} ${child.y}$`));
    expect(edge).not.toMatch(/ [HVL] /);
  });

  it('uses smooth pure cubic bezier curves for the shared trunk and every wrapped branch inside gaps', () => {
    const siblings = Array.from({ length: 7 }, (_, i) => ({ id: `child-${i}`, parentId: 'parent', height: 72 }));
    const layout = layoutWorktreeGraph([{ id: 'parent', height: 72 }, ...siblings], 800);
    expect(layout.trunks.size).toBe(1);
    const trunk = layout.trunks.get('parent')!;
    expect(trunk).toMatch(/ C /);
    expect(trunk).not.toMatch(/ [HVL] /);
    for (const child of siblings) {
      const path = layout.edges.get(child.id)!;
      const box = layout.boxes.get(child.id)!;
      expect(path).toMatch(/ C /);
      expect(path).not.toMatch(/ [HVL] /);
      // Verify control point y coordinates never dip below target card top edge
      const coords = [...path.matchAll(/[-+]?\d*\.?\d+/g)].map(m => Number(m[0]));
      for (let i = 1; i < coords.length; i += 2) {
        expect(coords[i]).toBeLessThanOrEqual(box.y);
      }
    }
  });

  it('keeps a branch visible when its parent is missing', () => {
    const layout = layoutWorktreeGraph([{ id: 'incident', parentId: 'missing', height: 72 }], 360);
    expect(layout.boxes.has('incident')).toBe(true);
    expect(layout.edges.size).toBe(0);
    expect(layout.parents.get('incident')).toBeUndefined();
  });
});
