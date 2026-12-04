import type { Diagram } from './model';
import { cssColor, paletteVars, resolveColor, type StyleKey } from './style';
import type { IconData, LegendEntry, Theme } from './svg';

/**
 * Helpers shared by the 2D (`svg.ts`) and isometric (`iso.ts`) renderers. Not part of the
 * package's public API.
 */

export const COLORS = {
  light: {
    bg: '#ffffff',
    text: '#1c2330',
    muted: '#667085',
    node: '#ffffff',
    border: '#c9ced6',
    groupBg: 'rgba(37,99,235,0.05)',
    groupBorder: '#93a8d6',
    edge: '#5b6472',
    labelBg: '#ffffff',
  },
  dark: {
    bg: '#12151b',
    text: '#e4e7ec',
    muted: '#98a2b3',
    node: '#222833',
    border: '#3a4250',
    groupBg: 'rgba(91,141,239,0.08)',
    groupBorder: '#4b5f8a',
    edge: '#98a2b3',
    labelBg: '#12151b',
  },
};

export const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const round = (v: number) => Math.round(v * 10) / 10;

const RTL_RE = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const LETTER_RE = /\p{L}/u;

/**
 * Whether text reads right to left, by its first strong (letter) character, like `dir="auto"`.
 * "API שרת" stays left to right; "שרת API" is right to left.
 */
export function isRtlText(text: string): boolean {
  for (const ch of text) {
    if (RTL_RE.test(ch)) return true;
    if (LETTER_RE.test(ch)) return false;
  }
  return false;
}

/** Splits a label into at most `maxLines` lines of about `width` characters. */
export function wrap(text: string, width: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (!line) line = w;
    else if ((line + ' ' + w).length <= width) line += ' ' + w;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1]!.slice(0, width - 1) + '…';
    return kept;
  }
  return lines.map((l) => (l.length > width + 4 ? l.slice(0, width + 3) + '…' : l));
}

export function textEl(
  text: string,
  x: number,
  y: number,
  cls: string,
  anchor = 'middle',
  style = '',
): string {
  // Right-to-left labels get an explicit direction so they render correctly outside browsers.
  // SVG 1.1 renderers know `embed` (not `isolate`); the label is the whole text run, so the
  // embedding isolates it the same way. A start-anchored label keeps its left edge at `x`.
  const rtl = isRtlText(text);
  const dir = rtl ? ' direction="rtl" unicode-bidi="embed"' : '';
  const a = rtl && anchor === 'start' ? 'end' : anchor;
  return `<text x="${x}" y="${y}" class="${cls}" text-anchor="${a}"${dir}${style}>${escapeXml(text)}</text>`;
}

/** Theme CSS custom properties for one palette, as a declaration list. */
export const themeVars = (c: (typeof COLORS)['light']) =>
  `--bg:${c.bg};--text:${c.text};--muted:${c.muted};--node:${c.node};--border:${c.border};` +
  `--group-bg:${c.groupBg};--group-border:${c.groupBorder};--edge:${c.edge};--label-bg:${c.labelBg};`;

export function themeCss(theme: Theme): string {
  const base =
    `.bg{fill:var(--bg)}.node{fill:var(--node);stroke:var(--border)}` +
    `.group{fill:var(--group-bg);stroke:var(--group-border);stroke-dasharray:6 4}` +
    `.junction{fill:var(--muted)}.edge{fill:none;stroke:var(--edge);stroke-width:1.5}` +
    `.arrow{fill:var(--edge)}.icon{color:var(--text)}` +
    `.label,.group-label,.edge-label,.legend-label,.legend-title{fill:var(--text);font-family:system-ui,-apple-system,'Segoe UI','Noto Sans','Noto Sans Hebrew','Noto Sans Arabic',sans-serif}` +
    `.label,.legend-label{font-size:11px}.group-label,.legend-title{font-size:12px;font-weight:600}.edge-label{font-size:10px}` +
    `.edge-label-bg{fill:var(--label-bg)}.legend{fill:var(--bg);stroke:var(--border)}`;
  if (theme === 'auto') {
    return (
      `svg{${themeVars(COLORS.light)}${paletteVars('light')}}` +
      `@media (prefers-color-scheme: dark){svg{${themeVars(COLORS.dark)}${paletteVars('dark')}}}${base}`
    );
  }
  return `svg{${themeVars(COLORS[theme])}}${base}`;
}

export const ARROW_DEFS = `<defs><marker id="opsdraw-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="arrow"/></marker></defs>`;

/** The `<svg>` opening tag, title, description and (optionally) the embedded source. */
export function svgHeader(
  diagram: Diagram,
  width: number,
  height: number,
  source: string | null,
  sourceId: string,
): string[] {
  const title = diagram.title ?? 'Architecture diagram';
  const desc = `${diagram.nodes.filter((n) => n.kind === 'service').length} services, ${diagram.nodes.filter((n) => n.kind === 'group').length} groups, ${diagram.edges.length} connections`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="opsdraw-title opsdraw-desc">`,
    `<title id="opsdraw-title">${escapeXml(title)}</title>`,
    `<desc id="opsdraw-desc">${escapeXml(desc)}</desc>`,
  ];
  if (source !== null) {
    out.push(`<metadata id="${sourceId}" data-format="mermaid">${escapeXml(source)}</metadata>`);
  }
  return out;
}

export type Paint = (value: string | undefined, role: StyleKey) => string | undefined;

/** A theme-following color for a style value, validated again (the diagram may be hand-made). */
export const makePaint =
  (theme: Theme): Paint =>
  (value, role) =>
    theme === 'auto' ? cssColor(value, role) : resolveColor(value, role, theme);

/** ` style="..."` from CSS properties whose values passed `paint` (hex, var(), our rgba). */
export const styleAttr = (props: [string, string | undefined][]) => {
  const css = props
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
  return css ? ` style="${escapeXml(css)}"` : '';
};

export type IconFn = (ref: string | undefined, x: number, y: number, size: number) => string;

/** Draws an icon in a `size` square at (x, y), or a dashed placeholder when it can't be resolved. */
export const makeIcon =
  (resolveIcon: ((ref: string) => IconData | null) | undefined): IconFn =>
  (ref, x, y, size) => {
    const data = ref ? resolveIcon?.(ref) : null;
    if (!data) {
      return `<rect x="${round(x)}" y="${round(y)}" width="${size}" height="${size}" rx="4" fill="none" stroke="currentColor" stroke-dasharray="3 2" class="icon"/>`;
    }
    const s = size / Math.max(data.width, data.height);
    return `<g class="icon" transform="translate(${round(x)} ${round(y)}) scale(${round(s * 1000) / 1000})">${data.body}</g>`;
  };

export const LEGEND = { pad: 10, row: 22, title: 22, gap: 20 };

/** The size of the legend box for these entries. */
export function legendSize(entries: readonly LegendEntry[], title: string) {
  return {
    w: Math.round(
      Math.max(title.length * 7.5, ...entries.map((e) => Math.min(e.label.length, 48) * 6.4 + 26)) +
        LEGEND.pad * 2,
    ),
    h: LEGEND.pad * 2 + LEGEND.title + entries.length * LEGEND.row - 4,
  };
}

/** The legend box, drawn flat with its top-left corner at (x, y). */
export function legendSvg(
  entries: readonly LegendEntry[],
  legendTitle: string,
  box: { x: number; y: number; w: number; h: number },
  icon: IconFn,
  paint: Paint,
): string[] {
  const { x, y, w, h } = box;
  const out = [
    `<g class="legend-box"><rect class="legend" x="${round(x)}" y="${round(y)}" width="${w}" height="${h}" rx="8"/>`,
    textEl(legendTitle, round(x + LEGEND.pad), round(y + LEGEND.pad + 12), 'legend-title', 'start'),
  ];
  entries.forEach((entry, i) => {
    const top = y + LEGEND.pad + LEGEND.title + i * LEGEND.row;
    const label = entry.label.length > 48 ? `${entry.label.slice(0, 47)}…` : entry.label;
    if (entry.kind === 'icon') out.push(icon(entry.icon, x + LEGEND.pad, top, 16));
    else {
      const s = entry.style;
      out.push(
        `<rect class="node" x="${round(x + LEGEND.pad)}" y="${round(top + 2)}" width="16" height="12" rx="3"${styleAttr(
          [['stroke', paint(s?.stroke ?? s?.fill ?? s?.color, 'stroke')]],
        )}/>`,
      );
      const fill = paint(s?.fill, 'fill');
      if (fill)
        out.push(
          `<rect x="${round(x + LEGEND.pad)}" y="${round(top + 2)}" width="16" height="12" rx="3"${styleAttr([['fill', fill]])}/>`,
        );
    }
    out.push(
      textEl(
        label,
        round(x + LEGEND.pad + 24),
        round(top + 12),
        'legend-label',
        'start',
        entry.kind === 'color' ? styleAttr([['fill', paint(entry.style?.color, 'color')]]) : '',
      ),
    );
  });
  out.push('</g>');
  return out;
}
