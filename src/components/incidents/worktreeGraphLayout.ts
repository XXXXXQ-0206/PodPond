import { routeChildEdges } from './worktreeGraphEdges';

export interface WorktreeLayoutNode {
  id: string;
  parentId?: string;
  height: number;
}

export interface WorktreeGraphBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorktreeEdgeGroupSpec {
  parentId: string;
  rowNodeIds: string[][];
  railDelta: number;
  rowGap: number;
  railInset: number;
}

export function routeLayoutEdges(
  boxes: ReadonlyMap<string, WorktreeGraphBox>,
  edgeSpecs: readonly WorktreeEdgeGroupSpec[],
) {
  const edges = new Map<string, string>();
  const trunks = new Map<string, string>();
  for (const spec of edgeSpecs) {
    const parentBox = boxes.get(spec.parentId);
    if (!parentBox) continue;
    const rows = spec.rowNodeIds
      .map(rowIds => rowIds.flatMap(id => {
        const box = boxes.get(id);
        return box ? [{ id, x: box.x + box.width / 2, y: box.y }] : [];
      }))
      .filter(row => row.length > 0);
    if (!rows.length) continue;
    const from = { x: parentBox.x + parentBox.width / 2, y: parentBox.y + parentBox.height };
    const links = routeChildEdges(from, rows, parentBox.x - spec.railDelta, spec.rowGap, spec.railInset);
    if (links.trunk) trunks.set(spec.parentId, links.trunk);
    for (const [child, path] of links.edges) edges.set(child, path);
  }
  return { edges, trunks };
}

export const GRAPH_PADDING = 12;
const COLUMN_GAP = 18;
const ROW_GAP = 36;
const MIN_CARD_WIDTH = 108;
const MAX_COLUMNS = 3;

interface Row {
  nodes: WorktreeLayoutNode[];
  columns: number;
  height: number;
}

interface Branch {
  columns: number;
  height: number;
  rows: Row[];
}

export function layoutWorktreeGraph(nodes: readonly WorktreeLayoutNode[], viewportWidth: number) {
  const boxes = new Map<string, WorktreeGraphBox>();
  const edges = new Map<string, string>();
  const trunks = new Map<string, string>();
  const parents = new Map(nodes.map(node => [node.id, node.parentId]));
  const roots: WorktreeLayoutNode[] = [];
  const children = new Map<string, WorktreeLayoutNode[]>();
  const available = Math.max(MIN_CARD_WIDTH, (viewportWidth || 360) - GRAPH_PADDING * 2);
  const columns = Math.min(MAX_COLUMNS, Math.floor((available + COLUMN_GAP) / (MIN_CARD_WIDTH + COLUMN_GAP)));
  const cardLimit = viewportWidth >= 660 ? 190 : viewportWidth >= 320 ? 152 : 122;
  const cardWidth = Math.min(cardLimit, Math.floor((available - (columns - 1) * COLUMN_GAP) / columns));
  const stride = cardWidth + COLUMN_GAP;

  for (const node of nodes) {
    const parentId = parents.get(node.id);
    const path = new Set([node.id]);
    let parent = parentId;
    while (parent && !path.has(parent)) {
      path.add(parent);
      parent = parents.get(parent);
    }
    if (parent || !parentId || !parents.has(parentId)) {
      parents.set(node.id, undefined);
      roots.push(node);
      continue;
    }
    const siblings = children.get(parentId) ?? [];
    siblings.push(node);
    children.set(parentId, siblings);
  }

  const branches = new Map<string, Branch>();

  function packRows(siblings: readonly WorktreeLayoutNode[]) {
    const rows: Row[] = [];
    for (const node of siblings) {
      const branch = branches.get(node.id)!;
      let row = rows.at(-1);
      if (!row || row.columns + branch.columns > columns) {
        row = { nodes: [], columns: 0, height: 0 };
        rows.push(row);
      }
      row.nodes.push(node);
      row.columns += branch.columns;
      row.height = Math.max(row.height, branch.height);
    }
    return rows;
  }

  const order = [...roots];
  for (let index = 0; index < order.length; index += 1) {
    const descendants = children.get(order[index].id);
    if (descendants) order.push(...descendants);
  }
  for (const node of order.reverse()) {
    const rows = packRows(children.get(node.id) ?? []);
    branches.set(node.id, {
      columns: rows.reduce((width, row) => Math.max(width, row.columns), 1),
      height: rows.reduce((height, row) => height + ROW_GAP + row.height, node.height),
      rows,
    });
  }

  const forest = packRows(roots);
  if (!forest.length) {
    return {
      boxes,
      edges,
      trunks,
      edgeSpecs: [] as WorktreeEdgeGroupSpec[],
      parents,
      width: GRAPH_PADDING * 2,
      height: GRAPH_PADDING * 2,
    };
  }
  const forestColumns = Math.max(...forest.map(row => row.columns));
  interface Placement { node: WorktreeLayoutNode; x: number; y: number; railInset: number }
  const placements: Placement[] = [];

  function placeRows(rows: readonly Row[], x: number, y: number, span: number, railInset: number) {
    const ports = rows.map(row => {
      let left = x + (span - row.columns) * stride / 2;
      const portsInRow = row.nodes.map(node => {
        const branch = branches.get(node.id)!;
        placements.push({ node, x: left, y, railInset });
        const port = { id: node.id, x: left + branch.columns * stride / 2, y };
        left += branch.columns * stride;
        return port;
      });
      y += row.height + ROW_GAP;
      return portsInRow;
    });
    return { bottom: y - ROW_GAP, ports };
  }

  const { bottom } = placeRows(forest, GRAPH_PADDING - COLUMN_GAP / 2, GRAPH_PADDING, forestColumns, 0);
  const edgeSpecs: WorktreeEdgeGroupSpec[] = [];
  for (const { node, x, y, railInset } of placements) {
    const branch = branches.get(node.id)!;
    const box = { x: x + (branch.columns * stride - cardWidth) / 2, y, width: cardWidth, height: node.height };
    boxes.set(node.id, box);
    // Nested branches can share a left edge. Keep their rails inside that same gutter.
    const inset = (railInset + COLUMN_GAP / 2) / 2;
    placeRows(branch.rows, x, y + node.height + ROW_GAP, branch.columns, inset);
    if (branch.rows.length) {
      edgeSpecs.push({
        parentId: node.id,
        rowNodeIds: branch.rows.map(row => row.nodes.map(child => child.id)),
        railDelta: box.x - (x + inset),
        rowGap: ROW_GAP,
        railInset: inset,
      });
    }
  }
  const routed = routeLayoutEdges(boxes, edgeSpecs);
  for (const [id, trunk] of routed.trunks) trunks.set(id, trunk);
  for (const [child, path] of routed.edges) edges.set(child, path);
  return { boxes, edges, trunks, edgeSpecs, parents, width: forestColumns * stride - COLUMN_GAP + GRAPH_PADDING * 2, height: bottom + GRAPH_PADDING };
}
