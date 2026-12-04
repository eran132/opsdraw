import { parse } from '@mermaid-js/parser';
import { describe, expect, it } from 'vitest';
import {
  absoluteRects,
  anchor,
  autoLayout,
  lintDiagram,
  parseArchitecture,
  routePoints,
  serializeArchitecture,
  type ArchEdge,
  type ArchNode,
  type Diagram,
  type Point,
  type Rect,
} from '../src';
import { wrapRows } from '../src/wrap';

const read = (src: string) => {
  const { diagram, errors } = parseArchitecture(src);
  expect(errors).toEqual([]);
  return diagram;
};

/** `groups` zones of `perGroup` services in a chain, each zone linked to the next. */
function zones(groups: number, perGroup: number): Diagram {
  const total = groups * perGroup;
  const lines = ['architecture-beta'];
  for (let g = 0; g < groups; g++) lines.push(`  group g${g}(cloud)[Zone ${g}]`);
  for (let i = 0; i < total; i++)
    lines.push(`  service s${i}(server)[Service ${i}] in g${Math.floor(i / perGroup)}`);
  for (let i = 0; i < total; i++) {
    if (i % perGroup !== perGroup - 1) lines.push(`  s${i}:R --> L:s${i + 1}`);
    if (i % perGroup === 0 && i + perGroup < total) lines.push(`  s${i}:B --> T:s${i + perGroup}`);
  }
  return read(lines.join('\n'));
}

const topLevel = (d: Diagram) => {
  const rects = absoluteRects(d);
  return d.nodes.filter((n) => !n.parent).map((n) => rects.get(n.id)!);
};

function bounds(rs: Rect[]) {
  const x0 = Math.min(...rs.map((r) => r.x));
  const y0 = Math.min(...rs.map((r) => r.y));
  const w = Math.max(...rs.map((r) => r.x + r.w)) - x0;
  const h = Math.max(...rs.map((r) => r.y + r.h)) - y0;
  return { x0, y0, w, h, aspect: w / h };
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function expectNoOverlaps(rs: Rect[]) {
  for (let i = 0; i < rs.length; i++)
    for (let j = i + 1; j < rs.length; j++) expect(overlaps(rs[i]!, rs[j]!)).toBe(false);
}

/** Every route leaves and enters perpendicular to its sides, and every segment is orthogonal. */
function expectRoutesConnect(d: Diagram) {
  const rects = absoluteRects(d);
  for (const e of d.edges.filter((x) => x.route)) {
    const p = anchor(rects.get(e.from)!, e.fromSide);
    const q = anchor(rects.get(e.to)!, e.toSide);
    const first = e.route![0]!;
    const last = e.route!.at(-1)!;
    if (p.dx) expect(Math.abs(first.y - p.y)).toBeLessThanOrEqual(1);
    else expect(Math.abs(first.x - p.x)).toBeLessThanOrEqual(1);
    if (q.dx) expect(Math.abs(last.y - q.y)).toBeLessThanOrEqual(1);
    else expect(Math.abs(last.x - q.x)).toBeLessThanOrEqual(1);
    const pts = routePoints(p, e.fromSide, e.route!, q, e.toSide);
    for (let i = 1; i < pts.length; i++)
      expect(pts[i]!.x === pts[i - 1]!.x || pts[i]!.y === pts[i - 1]!.y).toBe(true);
  }
}

const sides = (d: Diagram) => d.edges.map((e) => `${e.from}:${e.fromSide}>${e.toSide}:${e.to}`);

describe('autoLayout wraps long layouts', () => {
  const big = zones(12, 5);

  it('packs → into rows near the aspect ratio, keeping every edge and its sides', async () => {
    const strip = await autoLayout(big, 'RIGHT', { wrap: false });
    const laid = await autoLayout(big, 'RIGHT');
    const before = bounds(topLevel(strip));
    const after = bounds(topLevel(laid));
    expect(before.aspect).toBeGreaterThan(8);
    // Within a factor of 1.6 of 16:10; whole groups can't hit it exactly.
    expect(Math.abs(Math.log(after.aspect / 1.6))).toBeLessThan(Math.log(1.6));
    // Rows: groups at several heights, starting at the same left edge.
    const blocks = topLevel(laid);
    expect(new Set(blocks.map((r) => r.y)).size).toBeGreaterThan(1);
    expect(blocks.filter((r) => r.x === after.x0).length).toBeGreaterThan(1);
    expectNoOverlaps(blocks);
    expect(sides(laid)).toEqual(sides(strip));
    // Routes are kept, and edges between rows get one even where ELK drew a straight line.
    laid.edges.forEach((e, i) => {
      if (strip.edges[i]!.route) expect(e.route).toBeDefined();
    });
    expectRoutesConnect(laid);
    expect(lintDiagram(laid).filter((i) => i.code === 'port-conflict')).toEqual([]);
    const text = serializeArchitecture(laid);
    await expect(parse('architecture', text)).resolves.toBeDefined();
    expect(serializeArchitecture(read(text))).toBe(text);
  }, 120_000);

  it('packs ↓ into columns', async () => {
    const strip = await autoLayout(big, 'DOWN', { wrap: false });
    const laid = await autoLayout(big, 'DOWN');
    expect(bounds(topLevel(strip)).aspect).toBeLessThan(0.2);
    const blocks = topLevel(laid);
    const after = bounds(blocks);
    expect(Math.abs(Math.log(after.aspect / 1.6))).toBeLessThan(Math.log(2));
    // Columns: groups at several x positions, each column starting at the top.
    expect(new Set(blocks.map((r) => r.x)).size).toBeGreaterThan(1);
    expect(blocks.filter((r) => r.y === after.y0).length).toBeGreaterThan(1);
    expectNoOverlaps(blocks);
    expect(sides(laid)).toEqual(sides(strip));
    expectRoutesConnect(laid);
  }, 120_000);

  it('follows the aspect ratio it is given', async () => {
    const wide = bounds(topLevel(await autoLayout(big, 'RIGHT', { aspectRatio: 4 })));
    const tall = bounds(topLevel(await autoLayout(big, 'RIGHT', { aspectRatio: 0.75 })));
    expect(wide.aspect).toBeGreaterThan(tall.aspect * 2);
  }, 120_000);

  it('leaves a diagram that already fits as ELK laid it out', async () => {
    const d = read(`architecture-beta
  group cloud(cloud)[Cloud]
  service users(internet)[Users]
  service lb(server)[Load balancer] in cloud
  service api(server)[API] in cloud
  service db(database)[Database] in cloud
  users:R --> L:lb
  lb:R --> L:api
  api:R --> L:db
`);
    for (const dir of ['RIGHT', 'DOWN'] as const)
      expect(serializeArchitecture(await autoLayout(d, dir))).toBe(
        serializeArchitecture(await autoLayout(d, dir, { wrap: false })),
      );
  });
});

describe('wrapRows', () => {
  // Six services (96×88) in a strip, 150 apart; a chain of edges through all of them.
  const nodes: ArchNode[] = Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, kind: 'service' }));
  const rect = (i: number): Rect => ({ x: i * 150, y: 0, w: 96, h: 88 });
  const edges: ArchEdge[] = nodes.slice(1).map((n, i) => ({
    from: `n${i}`,
    to: n.id,
    fromSide: 'R',
    toSide: 'L',
  }));
  const input = (down = false) => {
    // Down the page: same sizes, positions mirrored.
    const flip = (r: Rect): Rect => (down ? { ...r, x: r.y, y: r.x * 1.1 } : r);
    return {
      nodes,
      edges: down
        ? edges.map((e) => ({ ...e, fromSide: 'B' as const, toSide: 'T' as const }))
        : edges,
      layout: Object.fromEntries(
        nodes.map((n, i) => [n.id, { x: flip(rect(i)).x, y: flip(rect(i)).y }]),
      ),
      rects: new Map(nodes.map((n, i) => [n.id, flip(rect(i))])),
      routes: edges.map((_, i): Point[] => {
        return down ? [{ x: 48, y: i * 165 + 126 }] : [{ x: i * 150 + 123, y: 44 }];
      }),
    };
  };
  const diagramOf = (down: boolean, w: ReturnType<typeof wrapRows>): Diagram => {
    const i = input(down);
    return {
      nodes,
      edges: i.edges.map((e, k) => (w.routes[k] ? { ...e, route: w.routes[k] } : e)),
      layout: w.layout,
      comments: [],
    } as unknown as Diagram;
  };

  it('stacks rows, translates routes inside a row and re-routes the edges between rows', () => {
    const w = wrapRows(input(), 'RIGHT', 1);
    expect(w.rows).toBeGreaterThan(1);
    const d = diagramOf(false, w);
    const rs = nodes.map((n) => absoluteRects(d).get(n.id)!);
    expectNoOverlaps(rs);
    expectRoutesConnect(d);
    const rowOf = (id: string) => w.layout[id]!.y;
    edges.forEach((e, k) => {
      const route = w.routes[k]!;
      if (rowOf(e.from) === rowOf(e.to)) {
        // Same row: the original route, moved with the row.
        expect(route).toHaveLength(1);
        expect(route[0]!.y).toBe(rowOf(e.from) + 44);
      } else {
        // Between rows: through the gap below the first row, clear of every block.
        const gapTop = rowOf(e.from) + 88;
        expect(route.some((p) => p.y > gapTop && p.y < rowOf(e.to))).toBe(true);
      }
    });
  });

  it('wraps a ↓ strip into columns', () => {
    const w = wrapRows(input(true), 'DOWN', 1);
    expect(w.rows).toBeGreaterThan(1);
    const d = diagramOf(true, w);
    expectNoOverlaps(nodes.map((n) => absoluteRects(d).get(n.id)!));
    expectRoutesConnect(d);
    expect(new Set(nodes.map((n) => w.layout[n.id]!.x)).size).toBeGreaterThan(1);
  });

  it('treats ids such as __proto__ as plain keys', () => {
    // A node called __proto__ with no position yet: reading layout[id] must not find
    // Object.prototype, and nothing may be written through it.
    const i = input();
    const id = '__proto__';
    const { n5: _, ...layout } = i.layout;
    const renamed = {
      ...i,
      nodes: nodes.map((n) => (n.id === 'n5' ? { ...n, id } : n)),
      edges: i.edges.map((e) => (e.to === 'n5' ? { ...e, to: id } : e)),
      layout,
      rects: new Map([...i.rects].map(([k, v]) => [k === 'n5' ? id : k, v])),
    };
    const w = wrapRows(renamed, 'RIGHT', 1);
    expect(w.rows).toBeGreaterThan(1);
    expect(Object.getPrototypeOf(w.layout)).toBe(Object.prototype);
    expect(Object.hasOwn(w.layout, id)).toBe(false);
    expect(Object.keys(w.layout).sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
  });

  it('goes round rows it skips, along the margin', () => {
    // A long edge from the first block to the last one, which lands two rows further down.
    const i = input();
    const long: ArchEdge = { from: 'n0', to: 'n5', fromSide: 'B', toSide: 'T' };
    const w = wrapRows(
      { ...i, edges: [...i.edges, long], routes: [...i.routes, undefined] },
      'RIGHT',
      0.5,
    );
    expect(w.rows).toBe(3);
    const route = w.routes.at(-1)!;
    const d = { ...diagramOf(false, w), edges: [{ ...long, route }] } as Diagram;
    expectRoutesConnect(d);
    const minX = Math.min(...nodes.map((n) => w.layout[n.id]!.x));
    const maxX = Math.max(...nodes.map((n) => w.layout[n.id]!.x + 96));
    expect(route.some((p) => p.x < minX || p.x > maxX)).toBe(true);
  });

  it('keeps a strip that is not much longer than the ratio', () => {
    const w = wrapRows(input(), 'RIGHT', 5);
    expect(w.rows).toBe(1);
    expect(w.layout).toEqual(input().layout);
    expect(w.routes).toEqual(input().routes);
  });
});
