import type { ArchNode, Diagram } from '@opsdraw/core';
import { fuzzyScore } from './CommandPalette';

/** A node, group or connection that Find (Ctrl+F) matched. */
export type FindHit =
  | { type: 'node'; id: string; kind: ArchNode['kind']; label: string }
  | { type: 'edge'; index: number; label: string; from: string; to: string };

/**
 * Lower case without accents and points, for comparing: "Café" finds with "cafe", a Hebrew label
 * with niqqud finds with plain letters, and full-width letters find as ASCII.
 */
export const foldText = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

interface Candidate {
  hit: FindHit;
  texts: string[];
}

/**
 * Nodes, groups and connections matching `query`, best first. Ids and labels of nodes and labels of
 * connections are searched, as the command palette searches commands (fuzzyScore). When some
 * text contains every word of the query, only those are kept: letters in order ("odb" for
 * "Orders DB") count only when nothing contains the query as typed, so a plain word does not
 * bring every label that happens to spell it out.
 */
export function findMatches(diagram: Diagram, query: string): FindHit[] {
  const q = foldText(query).trim();
  if (!q) return [];
  const words = q.split(/\s+/);
  const label = (id: string) => {
    const n = diagram.nodes.find((x) => x.id === id);
    return n?.label || id;
  };
  const candidates: Candidate[] = [
    ...diagram.nodes.map((n) => ({
      hit: { type: 'node' as const, id: n.id, kind: n.kind, label: n.label || n.id },
      texts: n.label && n.label !== n.id ? [n.label, n.id] : [n.id],
    })),
    ...diagram.edges.flatMap((e, index) =>
      e.label
        ? [
            {
              hit: {
                type: 'edge' as const,
                index,
                label: e.label,
                from: label(e.from),
                to: label(e.to),
              },
              texts: [e.label],
            },
          ]
        : [],
    ),
  ];
  const scored = candidates
    .map((c, order) => {
      const texts = c.texts.map(foldText);
      const whole = texts.join(' ');
      return {
        hit: c.hit,
        order,
        exact: words.every((w) => whole.includes(w)),
        score: Math.max(...texts.map((t) => fuzzyScore(q, t))),
      };
    })
    .filter((r) => r.score > 0 || r.exact);
  const exact = scored.filter((r) => r.exact);
  return (exact.length ? exact : scored)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map((r) => r.hit);
}
