import { absoluteRects, type Diagram, type Point, type Rect, type Side } from '@opsdraw/core';

const SIDES: readonly Side[] = ['R', 'B', 'L', 'T'];
const NORMALS: Record<Side, Point> = {
  R: { x: 1, y: 0 },
  B: { x: 0, y: 1 },
  L: { x: -1, y: 0 },
  T: { x: 0, y: -1 },
};

/**
 * The sides of a node at `from` ranked for an edge towards `to`, as auto layout (`assignPorts`)
 * ranks them: by the angle between the side's outward normal and the direction, horizontal sides
 * first on a 45° tie.
 */
export function rankSides(from: Point, to: Point): Side[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  const cost = (s: Side) => {
    if (!len) return SIDES.indexOf(s);
    const n = NORMALS[s];
    const cos = Math.max(-1, Math.min(1, (dx * n.x + dy * n.y) / len));
    return Math.acos(cos) + (s === 'T' || s === 'B' ? 1e-6 : 0);
  };
  return [...SIDES].sort((a, b) => cost(a) - cost(b) || SIDES.indexOf(a) - SIDES.indexOf(b));
}

/** Why a node can't take part in a new connection. */
export type ConnectBlock = 'group' | 'full' | 'self';

/**
 * The sides of a node that edges already use. Mermaid's architecture diagrams allow one edge per
 * node side; an end with a `{group}` modifier sits on the group's boundary and doesn't count.
 */
export function usedSides(d: Diagram, id: string): Set<Side> {
  const used = new Set<Side>();
  for (const e of d.edges) {
    if (e.from === e.to) continue;
    if (e.from === id && !e.fromGroup) used.add(e.fromSide);
    if (e.to === id && !e.toGroup) used.add(e.toSide);
  }
  return used;
}

/** Why `id` can't start a connection, or null when it can. */
export function connectSourceBlock(d: Diagram, id: string): ConnectBlock | null {
  const n = d.nodes.find((x) => x.id === id);
  if (!n) return 'self';
  // Groups are not edge endpoints in Mermaid; edges reach them through a node and {group}.
  if (n.kind === 'group') return 'group';
  if (usedSides(d, id).size >= SIDES.length) return 'full';
  return null;
}

export interface ConnectTarget {
  id: string;
  label: string;
  kind: Diagram['nodes'][number]['kind'];
  /** Set when the node can't be picked, with the reason shown next to it. */
  blocked: ConnectBlock | null;
}

/** Every other node, as a choice for "Connect to…", with the ones that can't be picked marked. */
export function connectTargets(d: Diagram, from: string): ConnectTarget[] {
  return d.nodes
    .filter((n) => n.id !== from)
    .map((n) => ({
      id: n.id,
      label: n.label || n.id,
      kind: n.kind,
      blocked:
        n.kind === 'group' ? 'group' : usedSides(d, n.id).size >= SIDES.length ? 'full' : null,
    }));
}

/**
 * Adds a connection from `from` to `to`, its sides picked as auto layout picks them: the free side
 * facing the other node, else the next best free side. Existing connections keep their sides.
 * Returns null when the connection isn't allowed (see `connectSourceBlock`, `connectTargets`).
 */
export function connectNodes(
  d: Diagram,
  from: string,
  to: string,
  rects: ReadonlyMap<string, Rect> = absoluteRects(d),
): { diagram: Diagram; index: number } | null {
  if (from === to || connectSourceBlock(d, from)) return null;
  const target = connectTargets(d, from).find((t) => t.id === to);
  if (!target || target.blocked) return null;
  const a = rects.get(from);
  const b = rects.get(to);
  const ca = a ? { x: a.x + a.w / 2, y: a.y + a.h / 2 } : { x: 0, y: 0 };
  const cb = b ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : { x: 1, y: 0 };
  const free = (id: string, ranked: Side[]) => {
    const used = usedSides(d, id);
    return ranked.find((s) => !used.has(s))!;
  };
  const edge = {
    from,
    to,
    fromSide: free(from, rankSides(ca, cb)),
    toSide: free(to, rankSides(cb, ca)),
    arrowEnd: true,
  };
  return { diagram: { ...d, edges: [...d.edges, edge] }, index: d.edges.length };
}
