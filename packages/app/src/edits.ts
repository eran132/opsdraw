import {
  descendantsOf,
  mapSourceLines,
  type ArchEdge,
  type ArchNode,
  type Diagram,
  type PaletteName,
  type SourceItem,
} from '@opsdraw/core';

/**
 * Diagram edits shared by the inspector and the canvas context menu. Each returns the whole new
 * diagram, so the caller applies it as one undo step.
 */

/** Colors the nodes and groups (not junctions) with a palette color, or takes the color off. */
export function applyColor(d: Diagram, ids: readonly string[], name: PaletteName | null): Diagram {
  const wanted = new Set(ids);
  return {
    ...d,
    nodes: d.nodes.map((n): ArchNode => {
      if (!wanted.has(n.id) || n.kind === 'junction') return n;
      const { style: _old, ...rest } = n;
      return name ? { ...rest, style: { fill: name, stroke: name } } : rest;
    }),
  };
}

/** Groups the nodes can be moved into: none of them, nor anything inside them. */
export function groupChoices(d: Diagram, ids: readonly string[]): ArchNode[] {
  const inside = new Set<string>();
  for (const id of ids) for (const x of descendantsOf(d, id)) inside.add(x);
  for (const id of ids) inside.add(id);
  return d.nodes.filter((n) => n.kind === 'group' && !inside.has(n.id));
}

/**
 * Puts the nodes inside a group, or at the top level with `parent` null. Positions are relative
 * to the parent, so the old ones are dropped and the canvas places the nodes again.
 */
export function moveToGroup(d: Diagram, ids: readonly string[], parent: string | null): Diagram {
  const moving = new Set(ids);
  const layout = { ...d.layout };
  for (const id of ids) delete layout[id];
  const nodes = d.nodes.map((n) => {
    if (!moving.has(n.id)) return n;
    const { parent: _old, ...rest } = n;
    return parent ? { ...rest, parent } : rest;
  });
  return { ...d, nodes, layout };
}

export type Arrow = 'none' | 'forward' | 'back' | 'both';

export const ARROWS: readonly Arrow[] = ['none', 'forward', 'back', 'both'];

/** Message keys of the arrow choices. */
export const ARROW_LABELS = {
  none: 'inspector.arrowNone',
  forward: 'inspector.arrowForward',
  back: 'inspector.arrowBack',
  both: 'inspector.arrowBoth',
} as const satisfies Record<Arrow, string>;

export const arrowOf = (e: ArchEdge): Arrow =>
  e.arrowStart && e.arrowEnd ? 'both' : e.arrowEnd ? 'forward' : e.arrowStart ? 'back' : 'none';

/** Replaces the edge at `index` with `change` of it. */
function updateEdge(d: Diagram, index: number, change: (e: ArchEdge) => ArchEdge): Diagram {
  return { ...d, edges: d.edges.map((e, i) => (i === index ? change(e) : e)) };
}

export const setArrow = (d: Diagram, index: number, arrow: Arrow): Diagram =>
  updateEdge(d, index, (e) => ({
    ...e,
    arrowStart: arrow === 'back' || arrow === 'both' || undefined,
    arrowEnd: arrow === 'forward' || arrow === 'both' || undefined,
  }));

/**
 * Turns a connection around: its ends, their sides and group attachments swap, and its route is
 * walked backwards. A forward arrow stays forward, so it now points at the other node.
 */
export const reverseEdge = (d: Diagram, index: number): Diagram =>
  updateEdge(d, index, (e) => {
    const { fromGroup, toGroup, route, ...rest } = e;
    const out: ArchEdge = {
      ...rest,
      from: e.to,
      to: e.from,
      fromSide: e.toSide,
      toSide: e.fromSide,
    };
    if (toGroup) out.fromGroup = true;
    if (fromGroup) out.toGroup = true;
    if (route?.length) out.route = [...route].reverse();
    return out;
  });

export type SourceTarget = SourceItem;

/**
 * The 1-based line of the text that declares a node, or the connection at `index` (connections
 * are numbered in the order the text lists them), or null when it is not there.
 */
export function sourceLine(text: string, target: SourceTarget): number | null {
  const map = mapSourceLines(text);
  const lines = target.type === 'node' ? map.nodes.get(target.id) : map.edges[target.index];
  return lines?.line ?? null;
}
