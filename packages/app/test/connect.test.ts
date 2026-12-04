import { describe, expect, it } from 'vitest';
import { parseArchitecture, serializeArchitecture, type Diagram } from '@opsdraw/core';
import {
  connectNodes,
  connectSourceBlock,
  connectTargets,
  rankSides,
  usedSides,
} from '../src/connect';

const read = (src: string): Diagram => {
  const { diagram, errors } = parseArchitecture(src);
  expect(errors).toEqual([]);
  return diagram;
};

const D = read(`architecture-beta
  group vpc(cloud)[VPC]
  service hub(server)[Hub] in vpc
  service n(server)[North] in vpc
  service e(server)[East] in vpc
  service s(server)[South] in vpc
  service w(server)[West] in vpc
  service x(database)[Extra]
  hub:T --> B:n
  hub:R --> L:e
  hub:B --> T:s
  hub:L --> R:w
  %% @pos vpc 0 0 800 800
  %% @pos hub 300 300
  %% @pos n 300 100
  %% @pos e 500 300
  %% @pos s 300 500
  %% @pos w 100 300
  %% @pos x 900 100
`);

describe('rankSides', () => {
  it('ranks the side facing the other node first, horizontal sides on a tie', () => {
    expect(rankSides({ x: 0, y: 0 }, { x: 10, y: 1 })[0]).toBe('R');
    expect(rankSides({ x: 0, y: 0 }, { x: 1, y: 10 })[0]).toBe('B');
    expect(rankSides({ x: 0, y: 0 }, { x: -10, y: -10 })[0]).toBe('L');
    expect(rankSides({ x: 0, y: 0 }, { x: 10, y: 1 })[3]).toBe('L');
  });
});

describe('connect targets', () => {
  it('knows which sides are in use', () => {
    expect([...usedSides(D, 'hub')].sort()).toEqual(['B', 'L', 'R', 'T']);
    expect([...usedSides(D, 'n')]).toEqual(['B']);
  });

  it('groups and full nodes cannot start a connection', () => {
    expect(connectSourceBlock(D, 'vpc')).toBe('group');
    expect(connectSourceBlock(D, 'hub')).toBe('full');
    expect(connectSourceBlock(D, 'x')).toBeNull();
    expect(connectSourceBlock(D, 'missing')).toBe('self');
  });

  it('lists the other nodes and disables groups and nodes with no free side', () => {
    const targets = connectTargets(D, 'x');
    expect(targets.map((t) => t.id)).not.toContain('x');
    expect(targets.find((t) => t.id === 'vpc')?.blocked).toBe('group');
    expect(targets.find((t) => t.id === 'hub')?.blocked).toBe('full');
    expect(targets.find((t) => t.id === 'n')).toMatchObject({ label: 'North', blocked: null });
  });

  it('ends with a {group} modifier do not take a side', () => {
    const d = read(`architecture-beta
  group g(cloud)[G]
  service a(server)[A] in g
  service b(server)[B]
  a{group}:R --> L:b
`);
    expect(usedSides(d, 'a').size).toBe(0);
    expect([...usedSides(d, 'b')]).toEqual(['L']);
  });
});

describe('connectNodes', () => {
  it('adds an edge with the facing sides and keeps the others', () => {
    const out = connectNodes(D, 'x', 'n')!;
    expect(out.index).toBe(4);
    expect(out.diagram.edges.slice(0, 4)).toEqual(D.edges);
    expect(out.diagram.edges[4]).toMatchObject({ from: 'x', to: 'n', fromSide: 'L', toSide: 'R' });
    expect(serializeArchitecture(out.diagram)).toContain('x:L --> R:n');
  });

  it('takes the next best side when the facing one is used', () => {
    // East's left side holds the edge from Hub; Extra is up and to its right.
    const out = connectNodes(D, 'w', 'e')!;
    expect(out.diagram.edges[4]).toMatchObject({ fromSide: 'B', toSide: 'B' });
    const d = connectNodes(D, 's', 'n')!.diagram;
    expect(d.edges[4]).toMatchObject({ fromSide: 'R', toSide: 'R' });
  });

  it('refuses connections Mermaid cannot draw', () => {
    expect(connectNodes(D, 'x', 'vpc')).toBeNull();
    expect(connectNodes(D, 'x', 'hub')).toBeNull();
    expect(connectNodes(D, 'hub', 'x')).toBeNull();
    expect(connectNodes(D, 'vpc', 'x')).toBeNull();
    expect(connectNodes(D, 'x', 'x')).toBeNull();
  });
});
