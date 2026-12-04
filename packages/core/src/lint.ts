import type { ArchEdge, Diagram, Side } from './model';
import { GENERIC_CATALOG, MERMAID_BUILTIN_ICONS, parseIconRef } from './icons';

/**
 * Lint checks for diagrams that parse fine but will render badly or not as intended:
 * icons that other Mermaid renderers can't draw, edges sharing a node side or spanning more than
 * one step of stock Mermaid's layout grid, unknown icons and leftovers such as empty groups,
 * unconnected services or `%% @z` tiers of nodes that don't exist.
 */

export interface LintIssue {
  severity: 'warning' | 'info';
  /** Stable machine-readable code, e.g. `port-conflict`. */
  code: string;
  message: string;
  nodeId?: string;
  /** 1-based line of the node's declaration, when `source` was given. */
  line?: number;
}

export interface LintOptions {
  /** Returns false for icon references that don't exist. Enables `unknown-icon`. */
  knownIcons?: (ref: string) => boolean;
  /** Icon references to draw suggestions from (default: built-ins and the curated catalog). */
  iconCandidates?: readonly string[];
  /** The diagram's Mermaid text, used to attach line numbers to node issues. */
  source?: string;
}

const BUILTINS = new Set<string>(MERMAID_BUILTIN_ICONS);

const DEFAULT_CANDIDATES = [
  ...MERMAID_BUILTIN_ICONS,
  ...GENERIC_CATALOG.flatMap((c) => c.icons.map((i) => i.ref)),
];

/** Classic Levenshtein edit distance. */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * Up to `n` candidates closest to `ref`, by edit distance on the name part (`lucide:servr` is
 * compared as `servr`). Candidates with the same prefix win ties; names that contain the query
 * (or are contained in it) count as close. Far-off names are not suggested at all.
 */
export function suggestIcons(ref: string, candidates: Iterable<string>, n = 3): string[] {
  const want = parseIconRef(ref.trim().toLowerCase());
  if (!want.name) return [];
  const limit = Math.max(2, Math.floor(want.name.length / 2));
  const scored: { ref: string; score: number }[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c)) continue;
    seen.add(c);
    const have = parseIconRef(c.toLowerCase());
    let d = levenshtein(want.name, have.name);
    if (
      d &&
      want.name.length >= 3 &&
      (have.name.includes(want.name) || want.name.includes(have.name))
    )
      d = Math.min(d, 1 + Math.abs(have.name.length - want.name.length) / 100);
    if (d > limit) continue;
    const samePrefix = (have.prefix ?? '') === (want.prefix ?? '');
    scored.push({ ref: c, score: d + (samePrefix ? 0 : 0.5) });
  }
  scored.sort((x, y) => x.score - y.score || x.ref.localeCompare(y.ref));
  return scored.slice(0, Math.max(0, n)).map((s) => s.ref);
}

/** Line numbers of node declarations in Mermaid source. */
function declarationLines(source: string): Map<string, number> {
  const out = new Map<string, number>();
  source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .forEach((l, i) => {
      const m = /^\s*(?:service|group|junction)\s+([A-Za-z_][\w-]*)/.exec(l);
      if (m && !out.has(m[1]!)) out.set(m[1]!, i + 1);
    });
  return out;
}

/** Line numbers of `%% @z` lines in Mermaid source, by id (the last one wins, like the parser). */
function tierLines(source: string): Map<string, number> {
  const out = new Map<string, number>();
  source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .forEach((l, i) => {
      const m = /^\s*%%\s*@z\s+([A-Za-z_][\w-]*)/.exec(l);
      if (m) out.set(m[1]!, i + 1);
    });
  return out;
}

const SIDE_NAMES: Record<Side, string> = { T: 'top', B: 'bottom', L: 'left', R: 'right' };

const edgeText = (e: ArchEdge) => `${e.from}:${e.fromSide} -> ${e.toSide}:${e.to}`;

/** A node's cell on stock Mermaid's layout grid; `map` numbers the connected part it is in. */
export interface GridCell {
  x: number;
  y: number;
  map: number;
}

const isX = (s: Side) => s === 'L' || s === 'R';

/** Mermaid's `shiftPositionByArchitectureDirectionPair`, quirks included (y grows upwards). */
function shift(x: number, y: number, lhs: Side, rhs: Side): [number, number] {
  if (isX(lhs)) return [x + (lhs === 'L' ? -1 : 1), isX(rhs) ? y : y + (rhs === 'T' ? 1 : -1)];
  return [isX(rhs) ? x + (rhs === 'L' ? 1 : -1) : x, y + (lhs === 'T' ? 1 : -1)];
}

/**
 * The grid cells stock Mermaid (GitHub, GitLab) gives services and junctions before its force
 * layout runs, replicating `getDataStructures` of Mermaid's architecture diagram: services, then
 * junctions, in declaration order; each node keeps one neighbour per side pair (a later edge with
 * the same pair replaces an earlier one); then a breadth-first walk from the first node not yet
 * placed. Positions stored in `@pos` play no part.
 */
export function stockMermaidGrid(diagram: Diagram): Map<string, GridCell> {
  const order = [
    ...diagram.nodes.filter((n) => n.kind === 'service'),
    ...diagram.nodes.filter((n) => n.kind === 'junction'),
  ].map((n) => n.id);
  const adj = new Map<string, Map<string, string>>(order.map((id) => [id, new Map()]));
  for (const e of diagram.edges) {
    if (e.fromSide === e.toSide) continue; // Mermaid drops LL, RR, TT and BB pairs
    adj.get(e.from)?.set(`${e.fromSide}${e.toSide}`, e.to);
    if (e.from !== e.to) adj.get(e.to)?.set(`${e.toSide}${e.fromSide}`, e.from);
  }
  const cells = new Map<string, GridCell>();
  const visited = new Set<string>();
  let map = 0;
  for (const start of order) {
    if (visited.has(start)) continue;
    cells.set(start, { x: 0, y: 0, map });
    const queue = [start];
    while (queue.length) {
      const id = queue.shift()!;
      visited.add(id);
      const { x, y } = cells.get(id)!;
      for (const [pair, next] of adj.get(id)!) {
        if (visited.has(next) || !adj.has(next)) continue;
        const [nx, ny] = shift(x, y, pair[0] as Side, pair[1] as Side);
        cells.set(next, { x: nx, y: ny, map });
        queue.push(next);
      }
    }
    map++;
  }
  return cells;
}

export function lintDiagram(diagram: Diagram, options: LintOptions = {}): LintIssue[] {
  const issues: LintIssue[] = [];
  const lines = options.source ? declarationLines(options.source) : new Map<string, number>();
  const at = (nodeId: string): Pick<LintIssue, 'nodeId' | 'line'> => {
    const line = lines.get(nodeId);
    return line === undefined ? { nodeId } : { nodeId, line };
  };

  // Icons GitHub/GitLab won't draw: anything that needs a registered icon pack.
  const packed = diagram.nodes.filter((n) => n.icon && !BUILTINS.has(n.icon));
  if (packed.length) {
    const ids = packed.map((n) => n.id);
    issues.push({
      severity: 'info',
      code: 'github-icons',
      message: `${ids.length} node(s) use icons that GitHub/GitLab's Mermaid can't draw (${ids.join(', ')}); export an SVG next to the file (opsdraw export) or use built-in icons (${MERMAID_BUILTIN_ICONS.join(', ')})`,
    });
  }

  if (options.knownIcons) {
    const candidates = options.iconCandidates ?? DEFAULT_CANDIDATES;
    for (const n of diagram.nodes) {
      if (!n.icon || options.knownIcons(n.icon)) continue;
      const tips = suggestIcons(n.icon, candidates, 3);
      issues.push({
        severity: 'warning',
        code: 'unknown-icon',
        message: `"${n.id}" uses unknown icon "${n.icon}"${tips.length ? `; did you mean ${tips.join(', ')}?` : ''}`,
        ...at(n.id),
      });
    }
  }

  // Mermaid architecture diagrams allow one edge per node side. Edges with a {group} modifier
  // attach to the group boundary instead, so they are left out.
  const ports = new Map<string, ArchEdge[]>();
  const use = (node: string, side: Side, e: ArchEdge) => {
    const k = `${node}\0${side}`;
    ports.set(k, [...(ports.get(k) ?? []), e]);
  };
  for (const e of diagram.edges) {
    if (!e.fromGroup) use(e.from, e.fromSide, e);
    if (!e.toGroup) use(e.to, e.toSide, e);
  }
  for (const [k, edges] of ports) {
    if (edges.length < 2) continue;
    const [node, side] = k.split('\0') as [string, Side];
    issues.push({
      severity: 'warning',
      code: 'port-conflict',
      message: `${edges.length} edges use the ${SIDE_NAMES[side]} (${side}) side of "${node}" (${edges.map(edgeText).join('; ')}); Mermaid allows one edge per side, so move one to another side or route them through a junction`,
      ...at(node),
    });
  }

  // GitHub ignores @pos and places nodes on Mermaid's grid from the edge sides alone. An edge
  // whose ends land more than one grid step apart breaks that layout (mermaid-js/mermaid#6166).
  const grid = stockMermaidGrid(diagram);
  for (const e of diagram.edges) {
    const a = grid.get(e.from);
    const b = grid.get(e.to);
    // Same-side edges (T to T, ...) are left out of the grid, so they can be any length.
    if (e.from === e.to || e.fromSide === e.toSide || !a || !b || a.map !== b.map) continue;
    const steps = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    if (steps <= 1) continue;
    issues.push({
      severity: 'warning',
      code: 'multi-hop-edge',
      message: `${edgeText(e)} spans ${steps} grid steps in the layout GitHub/GitLab's Mermaid derives from edge sides (it ignores @pos), so the diagram renders unpredictably there; route it through a junction or pick sides that make the two nodes neighbours`,
      ...at(e.from),
    });
  }

  const parents = new Set(diagram.nodes.map((n) => n.parent).filter(Boolean));
  for (const n of diagram.nodes) {
    if (n.kind === 'group' && !parents.has(n.id)) {
      issues.push({
        severity: 'info',
        code: 'empty-group',
        message: `Group "${n.id}" is empty`,
        ...at(n.id),
      });
    }
  }

  if (diagram.edges.length >= 3) {
    const connected = new Set(diagram.edges.flatMap((e) => [e.from, e.to]));
    for (const n of diagram.nodes) {
      if (n.kind === 'service' && !connected.has(n.id)) {
        issues.push({
          severity: 'info',
          code: 'isolated-node',
          message: `Service "${n.id}" has no edges`,
          ...at(n.id),
        });
      }
    }
  }

  // `%% @z` lines are kept for unknown ids (a typo, or a node that was removed): the tier does nothing.
  const ids = new Set(diagram.nodes.map((n) => n.id));
  const zLines = options.source ? tierLines(options.source) : new Map<string, number>();
  for (const id of Object.keys(diagram.tiers ?? {})) {
    if (ids.has(id)) continue;
    const line = zLines.get(id);
    issues.push({
      severity: 'warning',
      code: 'unknown-z',
      message: `"%% @z ${id}" names a node that does not exist; remove the line or fix the id`,
      nodeId: id,
      ...(line === undefined ? {} : { line }),
    });
  }

  return issues;
}
