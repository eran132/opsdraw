import { describe, expect, it } from 'vitest';
import { mapSourceLines, parseArchitecture, serializeArchitecture } from '../src';

const TEXT = [
  '---', // 1
  'title: Map', // 2
  '---', // 3
  'architecture-beta', // 4
  '  %% a plain comment', // 5
  '  group api(cloud)[API]', // 6
  '  service db(database)[מסד נתונים] in api', // 7
  '  service web(server)[Web]', // 8
  '  junction j in api', // 9
  '', // 10
  '  web:R --> L:db', // 11
  '  web{group}:B <-[calls]-> T:j', // 12
  '  web:R -- L:db', // 13
  '  %% @pos db 10 20', // 14
  '  %% @pos api 0 0 400 300', // 15
  '  %% @style db fill=blue', // 16
  '  %% @route web db 1,2 3,4', // 17
  '  %% @route web db 5,6 7,8', // 18
  '  %% @pos gone 1 1', // 19
  '  %% @route web gone 1,1', // 20
].join('\n');

describe('mapSourceLines', () => {
  const map = mapSourceLines(TEXT);

  it('finds the statement and directive lines of nodes, groups and junctions', () => {
    expect(map.nodes.get('api')).toEqual({ line: 6, directives: [15] });
    expect(map.nodes.get('db')).toEqual({ line: 7, directives: [14, 16] });
    expect(map.nodes.get('web')).toEqual({ line: 8, directives: [] });
    expect(map.nodes.get('j')).toEqual({ line: 9, directives: [] });
    expect(map.nodes.has('gone')).toBe(false);
  });

  it('numbers connections in text order and gives routes to them in turn', () => {
    expect(map.edges).toEqual([
      { line: 11, directives: [17] },
      { line: 12, directives: [] },
      { line: 13, directives: [18] },
    ]);
  });

  it('tells what each line belongs to', () => {
    expect(map.at.get(7)).toEqual({ type: 'node', id: 'db' });
    expect(map.at.get(16)).toEqual({ type: 'node', id: 'db' });
    expect(map.at.get(12)).toEqual({ type: 'edge', index: 1 });
    expect(map.at.get(18)).toEqual({ type: 'edge', index: 2 });
    for (const empty of [1, 2, 4, 5, 10, 19, 20]) expect(map.at.get(empty)).toBeUndefined();
  });

  it('agrees with the parser on connections and routes', () => {
    const { diagram } = parseArchitecture(TEXT);
    expect(map.edges).toHaveLength(diagram.edges.length);
    map.edges.forEach((e, i) => expect(e.directives.length > 0).toBe(!!diagram.edges[i]!.route));
  });

  it('keeps the first declaration of a duplicate id and counts edges with unknown ends', () => {
    const m = mapSourceLines('architecture-beta\nservice a\nservice a\nx:R -- L:y\na:R -- L:a');
    expect(m.nodes.get('a')!.line).toBe(2);
    expect(m.edges.map((e) => e.line)).toEqual([4, 5]);
    expect(m.at.get(3)).toBeUndefined();
  });

  it('handles Windows line ends and text before the header', () => {
    const m = mapSourceLines('architecture-beta\r\n  service a[A]\r\n  %% @pos a 1 2\r\n');
    expect(m.nodes.get('a')).toEqual({ line: 2, directives: [3] });
    expect(mapSourceLines('service a\narchitecture-beta\nservice b').nodes.size).toBe(0);
  });

  it('maps a serialized diagram fully', () => {
    const { diagram } = parseArchitecture(TEXT);
    const text = serializeArchitecture(diagram);
    const lines = text.split('\n');
    const m = mapSourceLines(text);
    for (const n of diagram.nodes) {
      expect(lines[m.nodes.get(n.id)!.line - 1]).toContain(` ${n.id}`);
    }
    // Every directive the serializer writes belongs to something.
    lines.forEach((l, i) => {
      if (/@(pos|style|route)\b/.test(l)) expect(m.at.get(i + 1)).toBeDefined();
    });
  });
});
