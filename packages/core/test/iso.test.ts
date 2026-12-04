import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ISO_ANGLES,
  extractSvgSource,
  parseArchitecture,
  renderDiagramSvg,
  renderIsometricSvg,
  serializeArchitecture,
  type Diagram,
} from '../src';

const fixture = (name: string): Diagram => {
  const src = readFileSync(new URL(`./fixtures/iso/${name}.mmd`, import.meta.url), 'utf8');
  const { diagram, errors } = parseArchitecture(src);
  expect(errors).toEqual([]);
  return diagram;
};

const icons: Record<string, { body: string; width: number; height: number }> = {
  server: { body: '<path d="M2 2h20v20H2z" fill="currentColor"/>', width: 24, height: 24 },
  database: { body: '<ellipse cx="12" cy="6" rx="9" ry="3"/>', width: 24, height: 24 },
};
const resolveIcon = (ref: string) => icons[ref] ?? null;

describe('renderIsometricSvg snapshots', () => {
  for (const name of ['flat', 'nested', 'tiers']) {
    const diagram = fixture(name);
    for (const angle of ISO_ANGLES) {
      for (const theme of ['light', 'dark'] as const) {
        it(`${name} at ${angle}° (${theme})`, async () => {
          const svg = renderIsometricSvg(diagram, { resolveIcon, theme, angle });
          await expect(svg).toMatchFileSnapshot(
            `./__snapshots__/iso/${name}-${angle}-${theme}.svg`,
          );
        });
      }
    }
  }
});

describe('renderIsometricSvg', () => {
  const nested = fixture('nested');

  it('reopens as the same diagram', () => {
    for (const name of ['flat', 'nested', 'tiers']) {
      const d = fixture(name);
      const svg = renderIsometricSvg(d, { angle: 90 });
      const source = extractSvgSource(svg);
      expect(source).toBe(serializeArchitecture(d));
      const reopened = parseArchitecture(source!);
      expect(reopened.errors).toEqual([]);
      expect(reopened.diagram).toEqual(d);
    }
    expect(renderIsometricSvg(nested, { embedSource: false })).not.toContain('<metadata');
  });

  it('is one well-formed SVG with plain text and the same title as the 2D export', () => {
    const svg = renderIsometricSvg(nested, { resolveIcon });
    expect(svg.match(/<svg/g)).toHaveLength(1);
    expect(svg).not.toContain('foreignObject');
    expect(svg).toContain('<title id="opsdraw-title">Nested groups</title>');
    const flat = renderDiagramSvg(nested);
    expect(flat).toContain('<title id="opsdraw-title">Nested groups</title>');
  });

  it('draws a plate per group, a block per service and a post per junction', () => {
    const svg = renderIsometricSvg(fixture('flat'));
    // Three faces per solid.
    expect(svg.match(/class="block"/g)).toHaveLength(9);
    expect(svg.match(/class="post"/g)).toHaveLength(3);
    expect(svg.match(/class="plate"/g) ?? []).toHaveLength(0);
    expect(renderIsometricSvg(nested).match(/class="plate"/g)).toHaveLength(9);
  });

  it('paints plates before the blocks standing on them, back to front', () => {
    for (const angle of ISO_ANGLES) {
      const svg = renderIsometricSvg(nested, { angle });
      const at = (id: string) => svg.indexOf(`<g data-id="${id}">`);
      expect(at('cloud')).toBeLessThan(at('vpc'));
      expect(at('vpc')).toBeLessThan(at('private'));
      expect(at('vpc')).toBeLessThan(at('lb'));
      expect(at('private')).toBeLessThan(at('app'));
    }
    // app stands behind db (smaller y) at 0°, in front of it at 180°.
    const order = (angle: 0 | 180) => {
      const svg = renderIsometricSvg(nested, { angle });
      return svg.indexOf('data-id="app"') < svg.indexOf('data-id="db"');
    };
    expect(order(0)).toBe(true);
    expect(order(180)).toBe(false);
  });

  it('raises nodes by their tiers and lifts a group with its contents', () => {
    const tiers = fixture('tiers');
    const flat = { ...tiers, tiers: {} };
    const top = (svg: string, id: string) => {
      const g = new RegExp(`<g data-id="${id}">\\n<path class="\\w+" d="M[-\\d.]+ ([-\\d.]+)`).exec(
        svg,
      );
      return Number(g![1]);
    };
    const raised = renderIsometricSvg(tiers);
    const level = renderIsometricSvg(flat);
    // Screen y of the same corner moves up by one tier (40) for apps and web, two for cdn.
    const shift = (id: string) =>
      top(level, id) - top(raised, id) - (top(level, 'db') - top(raised, 'db'));
    expect(shift('apps')).toBeCloseTo(40);
    expect(shift('web')).toBeCloseTo(40);
    expect(shift('cdn')).toBeCloseTo(80);
  });

  it('keeps labels upright and marks right-to-left ones', () => {
    const svg = renderIsometricSvg(fixture('flat'));
    expect(svg).toMatch(/direction="rtl" unicode-bidi="embed">מסד נתונים<\/text>/);
    expect(svg).toMatch(/<text [^>]*class="label iso-text"[^>]*>Web front end<\/text>/);
    expect(svg).not.toMatch(/<g transform="matrix[^"]*"><text[^>]*class="label/);
  });

  it('supports the legend and automatic theme', () => {
    const svg = renderIsometricSvg(nested, { legend: true, theme: 'auto' });
    expect(svg).toContain('class="legend-box"');
    expect(svg).toContain('prefers-color-scheme: dark');
  });

  it('renders an empty diagram', () => {
    const svg = renderIsometricSvg(parseArchitecture('architecture-beta\n').diagram);
    expect(svg).toContain('viewBox="0 0 248 148"');
  });
});
