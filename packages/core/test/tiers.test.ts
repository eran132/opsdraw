import { describe, expect, it } from 'vitest';
import {
  lintDiagram,
  merge3,
  mergeLayout,
  parseArchitecture,
  removeNode,
  renameNode,
  serializeArchitecture,
  structurallyEqual,
  type Diagram,
} from '../src';

const SRC = `architecture-beta

  group apps[Apps]

  service web(server)[Web] in apps
  service db(database)[DB]

  web:B --> T:db

  %% @layout opsdraw canvas positions (Mermaid ignores these lines)
  %% @pos apps 0 0 200 160
  %% @pos web 24 48
  %% @pos db 0 240
  %% @style apps fill=blue
  %% @z apps 2
  %% @z db -1
`;

const parse = (src: string): Diagram => {
  const { diagram, errors } = parseArchitecture(src);
  expect(errors).toEqual([]);
  return diagram;
};

describe('%% @z tiers', () => {
  it('round-trips, written after the @style lines', () => {
    const d = parse(SRC);
    expect(d.tiers).toEqual({ apps: 2, db: -1 });
    expect(serializeArchitecture(d)).toBe(SRC);
    expect(d.nodes.some((n) => 'z' in n)).toBe(false);
  });

  it('clamps tiers to -8..8 and leaves out tier 0 when writing', () => {
    const d = parse(SRC.replace('@z apps 2', '@z apps 12').replace('@z db -1', '@z db 0'));
    expect(d.tiers).toEqual({ apps: 8, db: 0 });
    const text = serializeArchitecture(d);
    expect(text).toContain('%% @z apps 8');
    expect(text).not.toContain('@z db');
  });

  it('keeps @z lines of unknown ids for lint, but does not write them', () => {
    const d = parse(`${SRC}  %% @z ghost 1\n`);
    expect(d.tiers?.ghost).toBe(1);
    expect(serializeArchitecture(d)).not.toContain('ghost');
  });

  it('is not part of the structure, and follows renames and removals', () => {
    const d = parse(SRC);
    expect(structurallyEqual(d, { ...d, tiers: {} })).toBe(true);
    expect(renameNode(d, 'db', 'store').tiers).toEqual({ apps: 2, store: -1 });
    expect(removeNode(d, 'apps').tiers).toEqual({ db: -1 });
  });
});

describe('mergeLayout with tiers', () => {
  it('keeps previous tiers for nodes that are still there', () => {
    const previous = parse(SRC);
    const next = parse(`architecture-beta
  group apps[Apps]
  service web(server)[Web] in apps
  service db(database)[Database]
  service cache(disk)[Cache]
  web:B --> T:db
`);
    const merged = mergeLayout(previous, next);
    expect(merged.diagram.tiers).toEqual({ apps: 2, db: -1 });
    expect(merged.changed).toEqual(['db']);
  });

  it("lets next's own tiers win and drops tiers of removed nodes", () => {
    const previous = parse(SRC);
    const next = parse(`architecture-beta
  group apps[Apps]
  service web(server)[Web] in apps
  %% @z apps 3
`);
    expect(mergeLayout(previous, next).diagram.tiers).toEqual({ apps: 3 });
  });
});

describe('merge3 with tiers', () => {
  it('takes the side that changed a tier, ours when both did, never as a conflict', () => {
    const ours = SRC.replace('@z apps 2', '@z apps 4');
    const theirs = SRC.replace('@z db -1', '@z db 1');
    const r = merge3(SRC, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(parse(r.text).tiers).toEqual({ apps: 4, db: 1 });

    const both = merge3(SRC, ours, SRC.replace('@z apps 2', '@z apps 5'));
    expect(both.conflicts).toEqual([]);
    expect(parse(both.text).tiers).toEqual({ apps: 4, db: -1 });
  });

  it('applies a removed tier and adds new ones', () => {
    const ours = SRC.replace('  %% @z db -1\n', '');
    const theirs = SRC.replace('%% @z apps 2', '%% @z apps 2\n  %% @z web 1');
    const r = merge3(SRC, ours, theirs);
    expect(parse(r.text).tiers).toEqual({ apps: 2, web: 1 });
    // Written once, by the serializer, not again as an unknown @ line.
    expect(r.text.match(/@z apps/g)).toHaveLength(1);
  });

  it('drops the tier of a node deleted on one side', () => {
    const ours = SRC.replace('  service db(database)[DB]\n', '').replace('  web:B --> T:db\n', '');
    const r = merge3(SRC, ours, SRC);
    expect(r.text).not.toContain('@z db');
    expect(r.text.match(/@z/g)).toHaveLength(1);
  });
});

describe('lint unknown-z', () => {
  it('warns about @z lines for ids that do not exist, with the line number', () => {
    const src = `${SRC}  %% @z ghost 1\n`;
    const issues = lintDiagram(parse(src), { source: src }).filter((i) => i.code === 'unknown-z');
    expect(issues).toEqual([
      {
        severity: 'warning',
        code: 'unknown-z',
        message: expect.stringContaining('"%% @z ghost"'),
        nodeId: 'ghost',
        line: src.split('\n').length - 1,
      },
    ]);
    expect(lintDiagram(parse(SRC)).some((i) => i.code === 'unknown-z')).toBe(false);
  });
});
