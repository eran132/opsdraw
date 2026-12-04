import type { ArchNode, Diagram } from '@opsdraw/core';
import type { Selection } from './Canvas';

/** The parts of i18next's `t` the names need; a plain function in the unit tests. */
export type Translate = (key: string, options?: Record<string, unknown>) => string;

const nameOf = (n: ArchNode) => n.label || n.id;

/**
 * What a screen reader announces for a node (D36), e.g. "Service Orders DB, database, in VPC,
 * 2 connections". Groups say how many nodes they hold instead of connections, which they can't
 * have. `iconTitle` names an icon the way the palette does.
 */
export function nodeName(
  d: Diagram,
  id: string,
  t: Translate,
  iconTitle: (ref: string) => string = (ref) => ref,
): string {
  const n = d.nodes.find((x) => x.id === id);
  if (!n) return id;
  const parts = [t(`keyboard.kind.${n.kind}`, { name: nameOf(n) })];
  if (n.icon) parts.push(iconTitle(n.icon));
  const parent = n.parent && d.nodes.find((x) => x.id === n.parent);
  if (parent) parts.push(t('keyboard.inGroup', { name: nameOf(parent) }));
  if (n.kind === 'group') {
    const count = d.nodes.filter((x) => x.parent === n.id).length;
    parts.push(t('keyboard.children', { count }));
  } else {
    const count = d.edges.filter((e) => e.from === n.id || e.to === n.id).length;
    parts.push(t('keyboard.connections', { count }));
  }
  return parts.join(', ');
}

/** What a screen reader announces for a connection, e.g. "Connection from Web to Orders DB". */
export function edgeName(d: Diagram, index: number, t: Translate): string {
  const e = d.edges[index];
  if (!e) return '';
  const label = (id: string) => {
    const n = d.nodes.find((x) => x.id === id);
    return n ? nameOf(n) : id;
  };
  const base = t('keyboard.edge', { from: label(e.from), to: label(e.to) });
  return e.label ? t('keyboard.edgeLabel', { name: base, label: e.label }) : base;
}

/** The polite live-region message for a new selection; empty when there is nothing to say. */
export function selectionMessage(d: Diagram, s: Selection, t: Translate): string {
  if (!s) return t('keyboard.selectionCleared');
  if (s.type === 'node') {
    const n = d.nodes.find((x) => x.id === s.id);
    return n ? t('keyboard.selected', { name: nameOf(n) }) : '';
  }
  if (s.type === 'nodes') return t('keyboard.selectedMany', { count: s.ids.length });
  const name = edgeName(d, s.index, t);
  return name ? t('keyboard.selected', { name }) : '';
}
