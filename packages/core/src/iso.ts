import type { ArchNode, Diagram, Point, Rect } from './model';
import { clampTier } from './model';
import { serializeArchitecture } from './mermaid';
import {
  SOURCE_METADATA_ID,
  absoluteRects,
  edgePoints,
  legendEntries,
  polylinePath,
  type SvgOptions,
  type Theme,
} from './svg';
import {
  ARROW_DEFS,
  LEGEND,
  escapeXml,
  isRtlText,
  legendSize,
  legendSvg,
  makeIcon,
  makePaint,
  round,
  styleAttr,
  svgHeader,
  textEl,
  themeCss,
  wrap,
} from './svg-shared';

/**
 * Renders a diagram in 2.5D (see docs/design/ISOMETRIC.md): groups become plates, services
 * become blocks standing on them, seen from above at an angle in a 2:1 dimetric projection.
 *
 * Everything comes from the same `%% @pos` layout as the 2D export, plus the optional
 * `%% @z` tiers. Like `renderDiagramSvg`, the file embeds the Mermaid source, so it reopens
 * as the original diagram.
 */

export type IsoAngle = 0 | 90 | 180 | 270;
export const ISO_ANGLES: readonly IsoAngle[] = [0, 90, 180, 270];

/** `lineJumps` is ignored: in isometric, crossing edges are already apart in depth. */
export interface IsoSvgOptions extends SvgOptions {
  /** View angle: the diagram is turned about its centre by this much first (default 0). */
  angle?: IsoAngle;
  /** Height of a service block, in diagram units (default `ISO_BLOCK_HEIGHT`). */
  blockHeight?: number;
}

export const ISO_BLOCK_HEIGHT = 24;
/** Thickness of a group plate. A nested group stands on its parent's plate. */
export const ISO_PLATE_THICKNESS = 8;
/** Height of one `%% @z` tier: the plate thickness plus a gap. */
export const ISO_TIER_HEIGHT = 40;
/** A junction is a small post. */
const POST = { size: 8, height: 12 };

/** A solid's extent along each axis, in the turned diagram's coordinates. */
interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  z0: number;
  z1: number;
}

interface Item {
  box: Box;
  /** Screen bounding box. */
  sx0: number;
  sx1: number;
  sy0: number;
  sy1: number;
  svg: string[];
}

/** 2:1 dimetric: x runs down-right, y down-left, z up. */
const project = (x: number, y: number, z: number): Point => ({ x: x - y, y: (x + y) / 2 - z });

const pathD = (pts: readonly Point[]) =>
  pts.map((p, i) => `${i ? 'L' : 'M'}${round(p.x)} ${round(p.y)}`).join(' ') + 'Z';

/** The 8 corners of a box, projected. */
function corners(b: Box): Point[] {
  const out: Point[] = [];
  for (const x of [b.x0, b.x1])
    for (const y of [b.y0, b.y1]) for (const z of [b.z0, b.z1]) out.push(project(x, y, z));
  return out;
}

const EPS = 0.01;

/**
 * Whether `a` must be painted before `b` (1), after it (-1), or either way (0). Boxes that do
 * not intersect are separated along at least one axis; the viewer looks from +x, +y and +z, so
 * the box on the low side of that axis is behind. Axes that disagree mean the two cannot hide
 * each other.
 */
function behind(a: Box, b: Box): number {
  let dir = 0;
  const axes: [number, number, number, number][] = [
    [a.x0, a.x1, b.x0, b.x1],
    [a.y0, a.y1, b.y0, b.y1],
    [a.z0, a.z1, b.z0, b.z1],
  ];
  for (const [a0, a1, b0, b1] of axes) {
    const aFirst = a1 <= b0 + EPS;
    const bFirst = b1 <= a0 + EPS;
    if (aFirst === bFirst) continue;
    const d = aFirst ? 1 : -1;
    if (dir && d !== dir) return 0;
    dir = d;
  }
  return dir;
}

/**
 * Painter's order: back to front. Pairs whose screen boxes overlap are ordered by `behind`;
 * everything else (and any cycle) falls back to the depth of the nearest bottom corner
 * (x + y), then z, then the order the items were made in.
 */
function paintOrder(items: readonly Item[]): Item[] {
  const n = items.length;
  const succ: number[][] = items.map(() => []);
  const indeg: number[] = items.map(() => 0);
  for (let i = 0; i < n; i++) {
    const a = items[i]!;
    for (let j = i + 1; j < n; j++) {
      const b = items[j]!;
      if (a.sx1 <= b.sx0 + EPS || b.sx1 <= a.sx0 + EPS) continue;
      if (a.sy1 <= b.sy0 + EPS || b.sy1 <= a.sy0 + EPS) continue;
      const d = behind(a.box, b.box);
      if (d > 0) {
        succ[i]!.push(j);
        indeg[j]!++;
      } else if (d < 0) {
        succ[j]!.push(i);
        indeg[i]!++;
      }
    }
  }
  const key = (i: number) => items[i]!.box.x1 + items[i]!.box.y1;
  const before = (i: number, j: number) =>
    key(i) - key(j) || items[i]!.box.z0 - items[j]!.box.z0 || i - j;
  const done: boolean[] = items.map(() => false);
  const out: Item[] = [];
  while (out.length < n) {
    let pick = -1;
    for (let i = 0; i < n; i++) {
      if (done[i] || indeg[i]! > 0) continue;
      if (pick < 0 || before(i, pick) < 0) pick = i;
    }
    // A cycle (boxes that overlap each other in turn): break it at the item furthest back.
    if (pick < 0) {
      for (let i = 0; i < n; i++) if (!done[i] && (pick < 0 || before(i, pick) < 0)) pick = i;
    }
    done[pick] = true;
    out.push(items[pick]!);
    for (const j of succ[pick]!) indeg[j]!--;
  }
  return out;
}

const ISO_COLORS = { light: { plate: '#eef2f9' }, dark: { plate: '#1f2633' } };

function isoCss(theme: Theme): string {
  const vars = (t: 'light' | 'dark') => `--plate:${ISO_COLORS[t].plate};`;
  const themed =
    theme === 'auto'
      ? `svg{${vars('light')}}@media (prefers-color-scheme: dark){svg{${vars('dark')}}}`
      : `svg{${vars(theme)}}`;
  return (
    themeCss(theme) +
    themed +
    `.block{fill:var(--node);stroke:var(--border);stroke-linejoin:round}` +
    `.plate{fill:var(--plate);stroke:var(--group-border);stroke-linejoin:round}` +
    `.post{fill:var(--muted)}.shade-l{fill:#000;fill-opacity:.15}.shade-r{fill:#000;fill-opacity:.3}` +
    `.iso-text{paint-order:stroke;stroke:var(--bg);stroke-width:3px;stroke-linejoin:round}`
  );
}

/** The affine map that lays ground coordinates (x, y) flat at height z. */
const onPlane = (z: number) => `matrix(1 0.5 -1 0.5 0 ${round(-z)})`;

export function renderIsometricSvg(diagram: Diagram, options: IsoSvgOptions = {}): string {
  const {
    resolveIcon,
    theme = 'light',
    embedSource = true,
    padding = 24,
    legend = false,
    legendTitle = 'Legend',
    angle = 0,
    blockHeight = ISO_BLOCK_HEIGHT,
  } = options;
  const height = Number.isFinite(blockHeight) && blockHeight > 0 ? blockHeight : ISO_BLOCK_HEIGHT;
  const turns = ((Math.round((Number(angle) || 0) / 90) % 4) + 4) % 4;
  const rects = absoluteRects(diagram);
  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));
  const paint = makePaint(theme);
  const icon = makeIcon(resolveIcon);

  // Turn about the centre of the 2D drawing (nodes and routes), a quarter at a time.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grow = (p: Point) => {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  };
  for (const r of rects.values()) {
    grow(r);
    grow({ x: r.x + r.w, y: r.y + r.h });
  }
  for (const e of diagram.edges) {
    if (e.route && rects.has(e.from) && rects.has(e.to)) e.route.forEach(grow);
  }
  const cx = rects.size ? (minX + maxX) / 2 : 0;
  const cy = rects.size ? (minY + maxY) / 2 : 0;
  const turn = (p: Point): Point => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    switch (turns) {
      case 1:
        return { x: cx - dy, y: cy + dx };
      case 2:
        return { x: cx - dx, y: cy - dy };
      case 3:
        return { x: cx + dy, y: cy - dx };
      default:
        return { x: p.x, y: p.y };
    }
  };
  const footprint = (r: Rect) => {
    const a = turn(r);
    const b = turn({ x: r.x + r.w, y: r.y + r.h });
    return {
      x0: Math.min(a.x, b.x),
      y0: Math.min(a.y, b.y),
      x1: Math.max(a.x, b.x),
      y1: Math.max(a.y, b.y),
    };
  };

  // Heights: a node stands on its parent's plate, lifted by its tier.
  const bases = new Map<string, number>();
  const baseOf = (id: string, depth = 0): number => {
    const cached = bases.get(id);
    if (cached !== undefined) return cached;
    const parent = byId.get(byId.get(id)?.parent ?? '');
    const floor = parent && depth < 64 ? baseOf(parent.id, depth + 1) + ISO_PLATE_THICKNESS : 0;
    const z = floor + clampTier(diagram.tiers?.[id]) * ISO_TIER_HEIGHT;
    bases.set(id, z);
    return z;
  };
  /** The height an edge end sits at: the plate surface for a group, the floor for the rest. */
  const surfaceOf = (n: ArchNode) => baseOf(n.id) + (n.kind === 'group' ? ISO_PLATE_THICKNESS : 0);

  let sMinX = Infinity;
  let sMinY = Infinity;
  let sMaxX = -Infinity;
  let sMaxY = -Infinity;
  const extend = (x0: number, y0: number, x1: number, y1: number) => {
    sMinX = Math.min(sMinX, x0);
    sMinY = Math.min(sMinY, y0);
    sMaxX = Math.max(sMaxX, x1);
    sMaxY = Math.max(sMaxY, y1);
  };

  const items: Item[] = [];
  const addItem = (box: Box, svg: string[]) => {
    const pts = corners(box);
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const item = {
      box,
      sx0: Math.min(...xs),
      sx1: Math.max(...xs),
      sy0: Math.min(...ys),
      sy1: Math.max(...ys),
      svg,
    };
    extend(item.sx0, item.sy0, item.sx1, item.sy1);
    items.push(item);
  };

  /**
   * The three visible faces of a box: the two front sides (darkened 15% and 30%, so the light
   * comes from the top left) and the top. `tint` goes over each face, like palette fills do in 2D.
   */
  const prism = (b: Box, cls: string, stroke: string | undefined, tint: string | undefined) => {
    const P = project;
    const top = [
      P(b.x0, b.y0, b.z1),
      P(b.x1, b.y0, b.z1),
      P(b.x1, b.y1, b.z1),
      P(b.x0, b.y1, b.z1),
    ];
    const left = [
      P(b.x0, b.y1, b.z1),
      P(b.x1, b.y1, b.z1),
      P(b.x1, b.y1, b.z0),
      P(b.x0, b.y1, b.z0),
    ];
    const right = [
      P(b.x1, b.y1, b.z1),
      P(b.x1, b.y0, b.z1),
      P(b.x1, b.y0, b.z0),
      P(b.x1, b.y1, b.z0),
    ];
    const strokeAttr = styleAttr([['stroke', stroke]]);
    const out: string[] = [];
    for (const [face, shade] of [
      [left, 'shade-l'],
      [right, 'shade-r'],
      [top, ''],
    ] as const) {
      const d = pathD(face);
      out.push(`<path class="${cls}" d="${d}"${strokeAttr}/>`);
      if (tint) out.push(`<path d="${d}"${styleAttr([['fill', tint]])}/>`);
      if (shade) out.push(`<path class="${shade}" d="${d}"/>`);
    }
    return out;
  };

  // Plates.
  for (const g of diagram.nodes) {
    if (g.kind !== 'group') continue;
    const f = footprint(rects.get(g.id)!);
    const z0 = baseOf(g.id);
    const box = { ...f, z0, z1: z0 + ISO_PLATE_THICKNESS };
    const s = g.style;
    const svg = [`<g data-id="${escapeXml(g.id)}">`];
    svg.push(...prism(box, 'plate', paint(s?.stroke, 'stroke'), paint(s?.fill, 'fill')));
    // The title lies flat on the plate along its front-left edge, reading away from the left
    // corner. Children stand behind it, so they rise away from it on screen and never hide it.
    const len = f.x1 - f.x0;
    const o = project(f.x0, f.y1 - 5, box.z1);
    const frame = `matrix(1 0.5 -1 0.5 ${round(o.x)} ${round(o.y)})`;
    const label = g.label ?? g.id;
    const rtl = isRtlText(label);
    const hasIcon = !!g.icon;
    const maxChars = Math.max(1, Math.floor((len - (hasIcon ? 44 : 24)) / 7));
    const text = label.length > maxChars ? `${label.slice(0, Math.max(1, maxChars - 1))}…` : label;
    const inner: string[] = [];
    if (hasIcon) inner.push(icon(g.icon, rtl ? len - 26 : 10, -13, 16));
    const tx = hasIcon ? 32 : 12;
    inner.push(
      textEl(
        text,
        round(rtl ? len - tx : tx),
        0,
        'group-label',
        'start',
        styleAttr([['fill', paint(s?.color, 'color')]]),
      ),
    );
    svg.push(`<g transform="${frame}">${inner.join('')}</g>`, '</g>');
    addItem(box, svg);
  }

  // Blocks and posts. Labels are drawn after all solids, so a block in front never hides one.
  const nodeLabels: string[] = [];
  for (const n of diagram.nodes) {
    if (n.kind === 'group') continue;
    const f = footprint(rects.get(n.id)!);
    const z0 = baseOf(n.id);
    if (n.kind === 'junction') {
      const mx = (f.x0 + f.x1) / 2;
      const my = (f.y0 + f.y1) / 2;
      const h = POST.size / 2;
      const box = { x0: mx - h, y0: my - h, x1: mx + h, y1: my + h, z0, z1: z0 + POST.height };
      addItem(box, [
        `<g data-id="${escapeXml(n.id)}">`,
        ...prism(box, 'post', undefined, undefined),
        '</g>',
      ]);
      continue;
    }
    const box = { ...f, z0, z1: z0 + height };
    const s = n.style;
    const svg = [`<g data-id="${escapeXml(n.id)}">`];
    svg.push(...prism(box, 'block', paint(s?.stroke, 'stroke'), paint(s?.fill, 'fill')));
    const size = Math.max(8, Math.min(40, f.x1 - f.x0 - 16, f.y1 - f.y0 - 16));
    const ix = (f.x0 + f.x1 - size) / 2;
    const iy = (f.y0 + f.y1 - size) / 2;
    svg.push(`<g transform="${onPlane(box.z1)}">${icon(n.icon, ix, iy, size)}</g>`);
    // The label stands upright in front of the block's nearest bottom corner.
    const at = project(f.x1, f.y1, z0);
    const lines = wrap(n.label ?? n.id, 16, 2);
    const textStyle = styleAttr([['fill', paint(s?.color, 'color')]]);
    lines.forEach((line, i) =>
      nodeLabels.push(
        textEl(line, round(at.x), round(at.y + 16 + i * 13), 'label iso-text', 'middle', textStyle),
      ),
    );
    const half = Math.max(...lines.map((l) => l.length)) * 3.3 + 3;
    extend(at.x - half, at.y, at.x + half, at.y + 20 + (lines.length - 1) * 13);
    svg.push('</g>');
    addItem(box, svg);
  }

  // Edges: along the 2D route at the height of the higher end, with a vertical riser at the
  // lower end. Each segment is painted on its own, so blocks hide the parts behind them.
  const edgeLabels: string[] = [];
  diagram.edges.forEach((e) => {
    const a = rects.get(e.from);
    const b = rects.get(e.to);
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (!a || !b || !from || !to) return;
    const flat = edgePoints(a, e.fromSide, b, e.toSide, e.route);
    const zs = surfaceOf(from);
    const zt = surfaceOf(to);
    const z = Math.max(zs, zt);
    const pts = flat.map((p) => ({ ...turn(p), z }));
    if (zs < z) pts.unshift({ ...pts[0]!, z: zs });
    if (zt < z) pts.push({ ...pts[pts.length - 1]!, z: zt });
    const last = pts.length - 2;
    for (let i = 0; i <= last; i++) {
      const p = pts[i]!;
      const q = pts[i + 1]!;
      if (Math.abs(p.x - q.x) + Math.abs(p.y - q.y) + Math.abs(p.z - q.z) < EPS) continue;
      const pp = project(p.x, p.y, p.z);
      const qq = project(q.x, q.y, q.z);
      const markers =
        (i === last && e.arrowEnd ? ' marker-end="url(#opsdraw-arrow)"' : '') +
        (i === 0 && e.arrowStart ? ' marker-start="url(#opsdraw-arrow)"' : '');
      addItem(
        {
          x0: Math.min(p.x, q.x),
          x1: Math.max(p.x, q.x),
          y0: Math.min(p.y, q.y),
          y1: Math.max(p.y, q.y),
          z0: Math.min(p.z, q.z),
          z1: Math.max(p.z, q.z),
        },
        [
          `<path class="edge" d="M${round(pp.x)} ${round(pp.y)} L${round(qq.x)} ${round(qq.y)}"${markers}/>`,
        ],
      );
    }
    if (e.label) {
      const mid = turn(polylinePath(flat).labelAt);
      const at = project(mid.x, mid.y, z);
      const w = Math.min(200, e.label.length * 6 + 10);
      edgeLabels.push(
        `<rect class="edge-label-bg" x="${round(at.x - w / 2)}" y="${round(at.y - 8)}" width="${round(w)}" height="16" rx="3"/>`,
        textEl(e.label, round(at.x), round(at.y + 3.5), 'edge-label'),
      );
      extend(at.x - w / 2, at.y - 8, at.x + w / 2, at.y + 8);
    }
  });

  if (!items.length) [sMinX, sMinY, sMaxX, sMaxY] = [0, 0, 200, 100];

  // The legend lies flat below the drawing, aligned with its left edge, as in 2D.
  const entries = legend ? legendEntries(diagram) : [];
  const legendBox = entries.length
    ? { x: sMinX, y: sMaxY + LEGEND.gap, ...legendSize(entries, legendTitle) }
    : null;
  if (legendBox) {
    sMaxX = Math.max(sMaxX, legendBox.x + legendBox.w);
    sMaxY = legendBox.y + legendBox.h;
  }

  const width = round(sMaxX - sMinX + padding * 2);
  const heightPx = round(sMaxY - sMinY + padding * 2);
  const out = svgHeader(
    diagram,
    width,
    heightPx,
    embedSource ? serializeArchitecture(diagram) : null,
    SOURCE_METADATA_ID,
  );
  out.push(
    `<style>${isoCss(theme)}</style>`,
    ARROW_DEFS,
    `<rect class="bg" width="100%" height="100%"/>`,
    `<g transform="translate(${round(padding - sMinX)} ${round(padding - sMinY)})">`,
  );
  for (const item of paintOrder(items)) out.push(...item.svg);
  out.push(...edgeLabels, ...nodeLabels);
  if (legendBox) out.push(...legendSvg(entries, legendTitle, legendBox, icon, paint));
  out.push('</g></svg>');
  return out.join('\n');
}
