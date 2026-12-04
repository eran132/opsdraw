import { describe, expect, it } from 'vitest';
import { parseMermaid } from '@opsdraw/core';
import {
  categoryOf,
  collectProblems,
  countProblems,
  fixEdit,
  iconChecker,
  nodeProblems,
  sortProblems,
  type Problem,
} from '../src/problems';

const check = iconChecker(['server', 'users', 'network', 'database']);

function problemsOf(text: string) {
  const { diagram, errors } = parseMermaid(text);
  return collectProblems(errors, diagram, text, check);
}

describe('categoryOf', () => {
  it('puts Mermaid-compatibility rules under GitHub', () => {
    expect(categoryOf('github-icons')).toBe('github');
    expect(categoryOf('port-conflict')).toBe('github');
    expect(categoryOf('multi-hop-edge')).toBe('github');
    // Future rules named github-* join without a table change.
    expect(categoryOf('github-ids')).toBe('github');
  });

  it('keeps other rules and parse errors under Diagram', () => {
    expect(categoryOf('unknown-icon')).toBe('diagram');
    expect(categoryOf('empty-group')).toBe('diagram');
    expect(categoryOf(undefined)).toBe('diagram');
  });
});

describe('collectProblems', () => {
  it('lists parse errors only while the text does not parse', () => {
    const problems = problemsOf('architecture-beta\n  service a(lucide:servr)[A]\n  oops\n');
    expect(problems).toEqual([
      expect.objectContaining({ severity: 'error', category: 'diagram', line: 3 }),
    ]);
  });

  it('runs the lint rules with their line numbers and an icon fix', () => {
    const text =
      'architecture-beta\n  service web(server)[Web]\n  service api(lucide:servr)[API]\n';
    const problems = problemsOf(text);
    const unknown = problems.find((p) => p.code === 'unknown-icon')!;
    expect(unknown).toMatchObject({
      severity: 'warning',
      category: 'diagram',
      line: 3,
      nodeId: 'api',
      fix: { kind: 'icon', nodeId: 'api', from: 'lucide:servr', to: 'lucide:server' },
    });
    expect(unknown.message).toContain('did you mean lucide:server');
    expect(problems.find((p) => p.code === 'github-icons')).toMatchObject({
      severity: 'info',
      category: 'github',
    });
  });

  it('offers no fix when nothing is close', () => {
    const problems = problemsOf('architecture-beta\n  service a(lucide:zzzzzzzzzz)[A]\n');
    expect(problems.find((p) => p.code === 'unknown-icon')?.fix).toBeUndefined();
  });

  it('reports a port conflict under GitHub, on the node', () => {
    const text = [
      'architecture-beta',
      '  service a(server)[A]',
      '  service b(server)[B]',
      '  service c(server)[C]',
      '  a:R --> L:b',
      '  a:R --> L:c',
    ].join('\n');
    const conflict = problemsOf(text).find((p) => p.code === 'port-conflict')!;
    expect(conflict).toMatchObject({ category: 'github', severity: 'warning', nodeId: 'a' });
    expect(conflict.line).toBe(2);
  });
});

describe('sortProblems', () => {
  it('orders Diagram before GitHub, then by severity, then by line', () => {
    const p = (severity: Problem['severity'], category: Problem['category'], line?: number) =>
      ({ severity, category, message: '', line }) as Problem;
    const sorted = sortProblems([
      p('info', 'diagram', 1),
      p('warning', 'github', 1),
      p('warning', 'diagram'),
      p('warning', 'diagram', 9),
      p('error', 'diagram', 5),
    ]);
    expect(sorted.map((x) => `${x.category}:${x.severity}:${x.line}`)).toEqual([
      'diagram:error:5',
      'diagram:warning:9',
      'diagram:warning:undefined',
      'diagram:info:1',
      'github:warning:1',
    ]);
  });
});

describe('countProblems and nodeProblems', () => {
  const problems: Problem[] = [
    { severity: 'warning', category: 'github', message: 'two edges', nodeId: 'a' },
    { severity: 'warning', category: 'diagram', message: 'bad icon', nodeId: 'a' },
    { severity: 'info', category: 'diagram', message: 'empty', nodeId: 'g' },
    { severity: 'error', category: 'diagram', message: 'oops', line: 3 },
  ];

  it('counts by severity', () => {
    expect(countProblems(problems)).toEqual({ error: 1, warning: 2, info: 1 });
  });

  it('badges nodes with warnings only', () => {
    expect([...nodeProblems(problems)]).toEqual([['a', ['two edges', 'bad icon']]]);
  });
});

describe('fixEdit', () => {
  const fix = { kind: 'icon', nodeId: 'api', from: 'lucide:servr', to: 'lucide:server' } as const;

  it('replaces the icon in the node declaration', () => {
    const text =
      'architecture-beta\n  service apis(lucide:servr)[X]\n  service api(lucide:servr)[API]\n';
    const edit = fixEdit(text, fix)!;
    const fixed = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
    expect(fixed).toBe(
      'architecture-beta\n  service apis(lucide:servr)[X]\n  service api(lucide:server)[API]\n',
    );
  });

  it('gives up when the text no longer has that icon', () => {
    expect(fixEdit('architecture-beta\n  service api(database)[API]\n', fix)).toBeNull();
    expect(fixEdit('architecture-beta\n', fix)).toBeNull();
  });
});

describe('iconChecker', () => {
  it('knows built-ins, bundled Lucide names and any imported pack', () => {
    expect(check.knownIcons('server')).toBe(true);
    expect(check.knownIcons('serverz')).toBe(false);
    expect(check.knownIcons('lucide:users')).toBe(true);
    expect(check.knownIcons('lucide:userz')).toBe(false);
    expect(check.knownIcons('aws:ec2')).toBe(true);
    expect(check.iconCandidates).toContain('lucide:network');
  });
});
