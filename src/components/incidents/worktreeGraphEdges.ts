// Smooth Cubic Bezier curve router with strict corridor/gap containment to prevent card occlusion.
const STEM_OFFSET = 6;
const STEM_RATIO = 0.56;
const MIN_STEM_DY = 14;

interface Port {
  x: number;
  y: number;
}

interface ChildPort extends Port {
  id: string;
}

function cardEdge(from: Port, to: Port) {
  const span = Math.max(0, to.y - from.y);
  const dy = Math.min(span * 0.65, Math.max(MIN_STEM_DY, span * STEM_RATIO));
  return `M ${from.x} ${from.y} C ${from.x} ${from.y + dy} ${to.x} ${to.y - dy} ${to.x} ${to.y}`;
}

function wrappedBranchEdge(railX: number, tapY: number, to: Port, rowGap: number) {
  const gap = Math.max(12, rowGap);
  const span = Math.max(12, to.y - tapY);
  const dy = Math.min(span * 0.62, gap * 0.62);
  return `M ${railX} ${tapY} C ${railX} ${tapY + dy} ${to.x} ${to.y - dy} ${to.x} ${to.y}`;
}

export function routeChildEdges(
  from: Port,
  rows: readonly ChildPort[][],
  railX: number,
  rowGap: number,
  gutterMargin = 4,
) {
  const edges = new Map<string, string>();
  const [first, ...wrapped] = rows;
  if (!first) return { edges };
  if (first.length === 1 && wrapped.length === 0) {
    edges.set(first[0].id, cardEdge(from, first[0]));
    return { edges };
  }

  const fork = { x: from.x, y: from.y + STEM_OFFSET };
  let trunk = `M ${from.x} ${from.y} C ${from.x} ${from.y + 2} ${from.x} ${from.y + 4} ${fork.x} ${fork.y}`;
  for (const child of first) {
    edges.set(child.id, cardEdge(fork, child));
  }
  if (!wrapped.length) return { edges, trunk };

  const lastTapY = wrapped.at(-1)![0].y - rowGap;
  const entryY = Math.max(fork.y + 4, Math.min(lastTapY, from.y + Math.min(rowGap * 0.78, 28)));
  const entryDy = Math.max(8, (entryY - fork.y) * 0.64);
  const entryCtrl2Y = Math.max(fork.y + 2, entryY - entryDy);
  trunk += ` C ${fork.x} ${fork.y + entryDy} ${railX} ${entryCtrl2Y} ${railX} ${entryY}`;

  if (lastTapY > entryY) {
    const descent = lastTapY - entryY;
    const bow = Math.min(gutterMargin * 0.55, Math.min(3.5, descent * 0.04));
    const bowX = railX - bow;
    trunk += ` C ${bowX} ${entryY + descent * 0.34} ${bowX} ${lastTapY - descent * 0.34} ${railX} ${lastTapY}`;
  }

  for (const row of wrapped) {
    const tapY = row[0].y - rowGap;
    for (const child of row) {
      edges.set(child.id, wrappedBranchEdge(railX, tapY, child, rowGap));
    }
  }
  return { edges, trunk };
}
