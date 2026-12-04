import type { Diagram } from '@opsdraw/core';

/** A node's absolute rectangle on the canvas. */
export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Something on the canvas the keyboard can land on. */
export type CanvasItem = { type: 'node'; id: string } | { type: 'edge'; index: number };

export type Direction = 'left' | 'right' | 'up' | 'down';

export const ALT_ARROWS: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

/**
 * Node ids in reading order: rows from top to bottom, and within a row from left to right (right
 * to left with `rtl`). Two boxes share a row when their tops are closer than half the shorter
 * one's height, so nodes a few pixels out of line still read as one row.
 */
export function readingOrder(boxes: readonly Box[], rtl = false): string[] {
  const byTop = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x || cmp(a.id, b.id));
  const rows: { top: number; h: number; boxes: Box[] }[] = [];
  for (const b of byTop) {
    const row = rows[rows.length - 1];
    if (row && b.y - row.top < Math.min(row.h, b.h) / 2) {
      row.boxes.push(b);
      row.h = Math.min(row.h, b.h);
    } else rows.push({ top: b.y, h: b.h, boxes: [b] });
  }
  return rows.flatMap((row) =>
    row.boxes
      .sort((a, b) => (rtl ? b.x + b.w - (a.x + a.w) : a.x - b.x) || a.y - b.y || cmp(a.id, b.id))
      .map((b) => b.id),
  );
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const centre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const inside = (p: { x: number; y: number }, b: Box) =>
  p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

/**
 * The node nearest to `from` in a direction (Alt+arrow), measured between centres: only nodes
 * whose centre lies that way count, and being off to the side costs twice as much as being far
 * along. A group around `from`, and nodes inside `from`, are not "beside" it and are skipped.
 */
export function nearestInDirection(
  from: Box,
  boxes: readonly Box[],
  direction: Direction,
): string | null {
  const c = centre(from);
  let best: { id: string; score: number } | null = null;
  for (const b of boxes) {
    if (b.id === from.id || inside(c, b) || inside(centre(b), from)) continue;
    const p = centre(b);
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    const along =
      direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
    if (along <= 0) continue;
    const across = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = Math.hypot(dx, dy) + 2 * across;
    if (!best || score < best.score || (score === best.score && cmp(b.id, best.id) < 0))
      best = { id: b.id, score };
  }
  return best?.id ?? null;
}

/**
 * The Tab order of the canvas: every node in reading order, then every connection, ordered by
 * where its source and then its target come in that reading order.
 */
export function tabOrder(diagram: Diagram, boxes: readonly Box[], rtl = false): CanvasItem[] {
  const known = new Set(diagram.nodes.map((n) => n.id));
  const nodes = readingOrder(
    boxes.filter((b) => known.has(b.id)),
    rtl,
  );
  const rank = new Map(nodes.map((id, i) => [id, i]));
  const at = (id: string) => rank.get(id) ?? Infinity;
  const edges = diagram.edges
    .map((e, index) => ({ e, index }))
    .filter(({ e }) => known.has(e.from) && known.has(e.to))
    .sort((a, b) => at(a.e.from) - at(b.e.from) || at(a.e.to) - at(b.e.to) || a.index - b.index);
  return [
    ...nodes.map((id): CanvasItem => ({ type: 'node', id })),
    ...edges.map(({ index }): CanvasItem => ({ type: 'edge', index })),
  ];
}

/** The item `step` places from `current` in `order`, or null past either end. */
export function stepItem(
  order: readonly CanvasItem[],
  current: CanvasItem | null,
  step: 1 | -1,
): CanvasItem | null {
  if (!order.length) return null;
  if (!current) return step > 0 ? order[0]! : order[order.length - 1]!;
  const i = order.findIndex((it) =>
    it.type === 'node'
      ? current.type === 'node' && current.id === it.id
      : current.type === 'edge' && current.index === it.index,
  );
  if (i < 0) return step > 0 ? order[0]! : order[order.length - 1]!;
  return order[i + step] ?? null;
}
