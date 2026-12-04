import type { ArchEdge, ArchNode, NodeLayout, Point, Rect, Side } from './model';
import { anchor } from './svg';

/** Width over height a wrapped layout aims for when the caller doesn't say: a 16:10 screen. */
export const DEFAULT_ASPECT_RATIO = 16 / 10;
/** Only a layout this many times longer along its direction than the target ratio wraps. */
const WRAP_FACTOR = 2;
/** Space between wrapped rows (or columns), before lanes for the edges that cross it. */
const ROW_GAP = 96;
/** Distance between edges running side by side through a gap or along the margin. */
const LANE = 12;
/** How far a re-routed edge leaves its side before it turns. */
const STUB = 24;

export interface WrapInput {
  nodes: readonly ArchNode[];
  edges: readonly ArchEdge[];
  /** Positions relative to the parent group, as ELK returned them. */
  layout: Record<string, NodeLayout>;
  /** Absolute rectangles of every node. */
  rects: ReadonlyMap<string, Rect>;
  /** Bend points per edge index, in absolute coordinates. */
  routes: readonly (Point[] | undefined)[];
}

export interface WrapResult {
  layout: Record<string, NodeLayout>;
  routes: (Point[] | undefined)[];
  /** How many rows (→) or columns (↓) the top level was packed into; 1 means unchanged. */
  rows: number;
}

/** The axes swapped, so a ↓ layout can be packed as if it were a → layout. */
const flipPoint = (p: Point): Point => ({ x: p.y, y: p.x });
const flipRect = (r: Rect): Rect => ({ x: r.y, y: r.x, w: r.h, h: r.w });
const FLIP_SIDE: Record<Side, Side> = { R: 'B', B: 'R', L: 'T', T: 'L' };

interface Slice {
  /** Extent along the direction of the layout. */
  a: number;
  b: number;
  /** Extent across it. */
  c: number;
  d: number;
}

/**
 * Wraps a long layout into rows. ELK's layered layout puts the top-level groups (and ungrouped
 * nodes) one after another along the direction, so a large diagram comes out as one very long
 * strip. This cuts the strip where no top-level block spans the cut and stacks the pieces, so the
 * whole keeps roughly `aspectRatio` (width over height). A → layout wraps into rows stacked
 * downwards; a ↓ layout wraps into columns placed left to right.
 *
 * Each row moves as one piece, so nodes, and the routes of edges between nodes in the same row,
 * are only translated. Edges between rows keep their sides and get a new orthogonal route through
 * the gaps between rows (and along the left or right margin when they skip rows), each in its own
 * lane. A layout that is not much longer than the ratio asks for is returned unchanged.
 */
export function wrapRows(
  input: WrapInput,
  direction: 'RIGHT' | 'DOWN',
  aspectRatio: number = DEFAULT_ASPECT_RATIO,
): WrapResult {
  const unchanged: WrapResult = { layout: input.layout, routes: [...input.routes], rows: 1 };
  if (!(aspectRatio > 0) || !Number.isFinite(aspectRatio)) return unchanged;
  const down = direction === 'DOWN';
  // Work in a frame where the layout runs along x and rows stack along y.
  const target = down ? 1 / aspectRatio : aspectRatio;
  const rect = (id: string) => {
    const r = input.rects.get(id);
    return r && (down ? flipRect(r) : r);
  };

  const ids = new Set(input.nodes.map((n) => n.id));
  const topOf = new Map<string, string>();
  const parentOf = new Map(input.nodes.map((n) => [n.id, n.parent]));
  const top = (id: string): string => {
    let cur = id;
    const seen = new Set<string>();
    for (;;) {
      const p = parentOf.get(cur);
      if (!p || !ids.has(p) || seen.has(p)) return cur;
      seen.add(cur);
      cur = p;
    }
  };
  for (const n of input.nodes) topOf.set(n.id, top(n.id));
  const blocks = input.nodes
    .filter((n) => topOf.get(n.id) === n.id)
    .map((n) => ({ id: n.id, r: rect(n.id) }))
    .filter((b): b is { id: string; r: Rect } => !!b.r);
  if (blocks.length < 2) return unchanged;

  const x0 = Math.min(...blocks.map((b) => b.r.x));
  const y0 = Math.min(...blocks.map((b) => b.r.y));
  const width = Math.max(...blocks.map((b) => b.r.x + b.r.w)) - x0;
  const height = Math.max(...blocks.map((b) => b.r.y + b.r.h)) - y0;
  if (!(height > 0) || width / height < target * WRAP_FACTOR) return unchanged;

  // Slices: runs of blocks whose extents along x overlap. A row is a run of whole slices.
  blocks.sort((p, q) => p.r.x - q.r.x || p.r.y - q.r.y);
  const slices: Slice[] = [];
  const sliceOf = new Map<string, number>();
  for (const { id, r } of blocks) {
    const last = slices.at(-1);
    if (last && r.x < last.b) {
      last.b = Math.max(last.b, r.x + r.w);
      last.c = Math.min(last.c, r.y);
      last.d = Math.max(last.d, r.y + r.h);
    } else {
      slices.push({ a: r.x, b: r.x + r.w, c: r.y, d: r.y + r.h });
    }
    sliceOf.set(id, slices.length - 1);
  }
  if (slices.length < 2) return unchanged;

  // Line breaking: for each candidate row length, fill rows greedily, and keep the candidate
  // whose result is closest to the target ratio (fewer rows on a tie).
  const breaksFor = (max: number): number[] => {
    const starts = [0];
    for (let j = 1; j < slices.length; j++)
      if (slices[j]!.b - slices[starts.at(-1)!]!.a > max) starts.push(j);
    return starts;
  };
  const rowsOf = (starts: number[]) =>
    starts.map((s, k) => {
      const end = (starts[k + 1] ?? slices.length) - 1;
      const run = slices.slice(s, end + 1);
      return {
        first: s,
        last: end,
        a: slices[s]!.a,
        b: slices[end]!.b,
        c: Math.min(...run.map((x) => x.c)),
        d: Math.max(...run.map((x) => x.d)),
      };
    });
  const score = (w: number, h: number) => Math.abs(Math.log(w / h / target));
  const widest = Math.max(...slices.map((s) => s.b - s.a));
  let best = { starts: [0], score: score(width, height) };
  const tried = new Set<string>();
  for (const s of slices) {
    const max = s.b - slices[0]!.a;
    if (max < widest) continue;
    const starts = breaksFor(max);
    const key = starts.join(',');
    if (tried.has(key)) continue;
    tried.add(key);
    const rows = rowsOf(starts);
    const w = Math.max(...rows.map((r) => r.b - r.a));
    const h = rows.reduce((sum, r) => sum + r.d - r.c, 0) + ROW_GAP * (rows.length - 1);
    const sc = score(w, h);
    if (sc < best.score - 1e-9) best = { starts, score: sc };
  }
  if (best.starts.length < 2) return unchanged;
  const rows = rowsOf(best.starts);
  const rowOfSlice = new Map<number, number>();
  rows.forEach((r, k) => {
    for (let s = r.first; s <= r.last; s++) rowOfSlice.set(s, k);
  });
  const rowOf = (id: string) => rowOfSlice.get(sliceOf.get(topOf.get(id) ?? id) ?? -1);

  // Edges between rows, and the gaps and margins they run through.
  type Cross = { edge: number; from: number; to: number; gaps: number[]; margin?: 'L' | 'R' };
  const cross: Cross[] = [];
  input.edges.forEach((e, i) => {
    const from = rowOf(e.from);
    const to = rowOf(e.to);
    if (from === undefined || to === undefined || from === to) return;
    const step = to > from ? 1 : -1;
    // The gap next to each end's row, on the side facing the other end; one gap when adjacent.
    const near = step > 0 ? from : from - 1;
    const far = step > 0 ? to - 1 : to;
    cross.push({ edge: i, from, to, gaps: near === far ? [near] : [near, far] });
  });
  const gapLanes = rows.map(() => 0);
  for (const c of cross) for (const g of c.gaps) gapLanes[g]!++;
  const gapSize = gapLanes.map((n) => Math.max(ROW_GAP, LANE * (n + 2)));

  // Rows: each moves as one piece, its first slice to the left edge and stacked downwards.
  const offsets: Point[] = [];
  let y = y0;
  rows.forEach((r, k) => {
    offsets.push({ x: x0 - r.a, y: y - r.c });
    y += r.d - r.c + gapSize[k]!;
  });
  const rowBottom = rows.map((r, k) => r.d + offsets[k]!.y);
  const right = x0 + Math.max(...rows.map((r) => r.b - r.a));
  const moved = (id: string): Rect | undefined => {
    const r = rect(id);
    const k = rowOf(id);
    if (!r || k === undefined) return r;
    return { ...r, x: r.x + offsets[k]!.x, y: r.y + offsets[k]!.y };
  };

  // Back in the caller's frame.
  const out = (p: Point): Point => {
    const q = { x: Math.round(p.x), y: Math.round(p.y) };
    return down ? flipPoint(q) : q;
  };
  // A Map, not an object: ids come from the file, and `__proto__` is a valid one.
  const moves = new Map<string, NodeLayout>(Object.entries(input.layout));
  for (const b of blocks) {
    const k = rowOf(b.id)!;
    const l = moves.get(b.id);
    if (!l) continue;
    const d = down ? flipPoint(offsets[k]!) : offsets[k]!;
    moves.set(b.id, { ...l, x: Math.round(l.x + d.x), y: Math.round(l.y + d.y) });
  }
  const layout: Record<string, NodeLayout> = Object.fromEntries(moves);

  const routes = input.routes.map((route, i) => {
    const e = input.edges[i];
    if (!route || !e) return route;
    const k = rowOf(e.from);
    if (k === undefined || k !== rowOf(e.to)) return route;
    const d = offsets[k]!;
    return route.map((p) => {
      const q = down ? flipPoint(p) : p;
      return out({ x: q.x + d.x, y: q.y + d.y });
    });
  });

  const gapUsed = rows.map(() => 0);
  const marginUsed = { L: 0, R: 0 };
  const laneY = (g: number) => {
    const n = ++gapUsed[g]!;
    // Spread the lanes evenly through the gap between row g and row g + 1.
    return rowBottom[g]! + (gapSize[g]! * n) / (gapLanes[g]! + 1);
  };
  for (const c of cross) {
    const e = input.edges[c.edge]!;
    const a = moved(e.from);
    const b = moved(e.to);
    if (!a || !b) continue;
    const fs = down ? FLIP_SIDE[e.fromSide] : e.fromSide;
    const ts = down ? FLIP_SIDE[e.toSide] : e.toSide;
    const p = anchor(a, fs);
    const q = anchor(b, ts);
    const p1 = { x: p.x + p.dx * STUB, y: p.y + p.dy * STUB };
    const q1 = { x: q.x + q.dx * STUB, y: q.y + q.dy * STUB };
    const pts: Point[] = [p1];
    const g1 = laneY(c.gaps[0]!);
    if (c.gaps.length === 1) {
      pts.push({ x: p1.x, y: g1 }, { x: q1.x, y: g1 });
    } else {
      // Rows in between: go round them along the nearer margin.
      const g2 = laneY(c.gaps[1]!);
      const side = p1.x - x0 + (q1.x - x0) <= right - p1.x + (right - q1.x) ? 'L' : 'R';
      const n = ++marginUsed[side];
      const mx = side === 'L' ? x0 - LANE * (n + 1) : right + LANE * (n + 1);
      pts.push({ x: p1.x, y: g1 }, { x: mx, y: g1 }, { x: mx, y: g2 }, { x: q1.x, y: g2 });
    }
    pts.push(q1);
    routes[c.edge] = simplify(pts).map(out);
  }
  return { layout, routes, rows: rows.length };
}

/** Drops repeated points and the middle points of straight runs. */
function simplify(pts: Point[]): Point[] {
  const dedup = pts.filter((p, i) => i === 0 || p.x !== pts[i - 1]!.x || p.y !== pts[i - 1]!.y);
  return dedup.filter((p, i) => {
    const a = dedup[i - 1];
    const b = dedup[i + 1];
    if (!a || !b) return true;
    return !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
  });
}
