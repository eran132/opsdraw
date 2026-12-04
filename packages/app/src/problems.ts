// The lint and icon modules on their own, without the rest of core (elkjs is most of it), so the
// lint worker stays small and starts quickly.
import { BUILTIN_TO_LUCIDE, parseIconRef } from '@opsdraw/core/icons';
import { lintDiagram, suggestIcons, type LintIssue } from '@opsdraw/core/lint';
import type { Diagram, ParseError } from '@opsdraw/core';

/**
 * The Problems panel's model: parse errors and `lintDiagram` issues (the rules and suggestions of
 * `opsdraw validate`) as rows, with the GitHub category of D29 and one-click fixes.
 */

export type ProblemSeverity = 'error' | 'warning' | 'info';
/** `github` collects what GitHub's (or GitLab's) Mermaid renders differently or not at all. */
export type ProblemCategory = 'diagram' | 'github';

/** A fix the app can make in the text: give a node another icon. */
export interface IconFix {
  kind: 'icon';
  nodeId: string;
  from: string;
  to: string;
}

export interface Problem {
  severity: ProblemSeverity;
  category: ProblemCategory;
  message: string;
  /** Lint rule id (`port-conflict`); none for parse errors. */
  code?: string;
  /** 1-based line in the text the problem was found in. */
  line?: number;
  nodeId?: string;
  fix?: IconFix;
}

/**
 * Lint rules that are about Mermaid compatibility, shown under "GitHub". New rules join by id
 * here; any rule whose id starts with `github-` joins on its own.
 */
export const GITHUB_RULES: ReadonlySet<string> = new Set([
  'github-icons',
  'port-conflict',
  // Edges spanning two or more steps of stock Mermaid's grid.
  'multi-hop-edge',
]);

export const categoryOf = (code: string | undefined): ProblemCategory =>
  code && (GITHUB_RULES.has(code) || code.startsWith('github-')) ? 'github' : 'diagram';

const SEVERITY_ORDER: Record<ProblemSeverity, number> = { error: 0, warning: 1, info: 2 };
const CATEGORY_ORDER: Record<ProblemCategory, number> = { diagram: 0, github: 1 };

/** Most severe first, then by line; problems without a line come last within a severity. */
export function sortProblems(problems: Problem[]): Problem[] {
  return [...problems].sort(
    (a, b) =>
      CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (a.line ?? Infinity) - (b.line ?? Infinity),
  );
}

export interface ProblemOptions {
  /** Returns false for icon references that don't exist (enables `unknown-icon`). */
  knownIcons?: (ref: string) => boolean;
  iconCandidates?: readonly string[];
}

/** Lint issue to row; an unknown icon with a close match gets a fix to that match. */
function fromIssue(
  issue: LintIssue,
  diagram: Diagram,
  options: ProblemOptions,
  suggested: Map<string, string | undefined>,
): Problem {
  const problem: Problem = {
    severity: issue.severity,
    category: categoryOf(issue.code),
    message: issue.message,
    code: issue.code,
  };
  if (issue.line !== undefined) problem.line = issue.line;
  if (issue.nodeId !== undefined) problem.nodeId = issue.nodeId;
  if (issue.code === 'unknown-icon' && issue.nodeId && options.iconCandidates) {
    const icon = diagram.nodes.find((n) => n.id === issue.nodeId)?.icon;
    // The same suggestion the message leads with: same function, same candidates.
    // Searching ~2000 names takes a while, so each icon is looked up once per run.
    if (icon && !suggested.has(icon))
      suggested.set(icon, suggestIcons(icon, options.iconCandidates, 1)[0]);
    const best = icon ? suggested.get(icon) : undefined;
    if (icon && best) problem.fix = { kind: 'icon', nodeId: issue.nodeId, from: icon, to: best };
  }
  return problem;
}

/** Parse errors as rows. */
export const parseProblems = (errors: readonly ParseError[]): Problem[] =>
  sortProblems(
    errors.map((e) => ({
      severity: 'error',
      category: 'diagram',
      message: e.message,
      line: e.line,
    })),
  );

/** The lint issues of a diagram that parsed, as rows; `source` is the text it came from. */
export function lintProblems(
  diagram: Diagram,
  source: string,
  options: ProblemOptions = {},
): Problem[] {
  const issues = lintDiagram(diagram, {
    source,
    ...(options.knownIcons ? { knownIcons: options.knownIcons } : {}),
    ...(options.iconCandidates ? { iconCandidates: options.iconCandidates } : {}),
  });
  const suggested = new Map<string, string | undefined>();
  return sortProblems(issues.map((i) => fromIssue(i, diagram, options, suggested)));
}

/**
 * The rows for a text: its parse errors when it has any (the diagram is then the last valid one,
 * and lint line numbers would not match the text), otherwise the lint issues of its diagram.
 */
export const collectProblems = (
  errors: readonly ParseError[],
  diagram: Diagram,
  source: string,
  options: ProblemOptions = {},
): Problem[] => (errors.length ? parseProblems(errors) : lintProblems(diagram, source, options));

export interface ProblemCounts {
  error: number;
  warning: number;
  info: number;
}

export function countProblems(problems: readonly Problem[]): ProblemCounts {
  const counts: ProblemCounts = { error: 0, warning: 0, info: 0 };
  for (const p of problems) counts[p.severity]++;
  return counts;
}

/**
 * Messages per node for the canvas badges: warnings and errors only, as info (an empty group, an
 * icon GitHub can't draw) would badge most diagrams.
 */
export function nodeProblems(problems: readonly Problem[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const p of problems) {
    if (!p.nodeId || p.severity === 'info') continue;
    out.set(p.nodeId, [...(out.get(p.nodeId) ?? []), p.message]);
  }
  return out;
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/**
 * The edit a fix makes in `text` as it is now, which may have moved on since the problem was
 * found: the icon in the node's declaration, `service api(servr)` to `service api(server)`.
 * Null when the declaration or its icon is no longer there.
 */
export function fixEdit(text: string, fix: IconFix): TextEdit | null {
  const decl = new RegExp(`^([ \\t]*(?:service|group|junction)[ \\t]+)${escape(fix.nodeId)}\\(`);
  let offset = 0;
  for (const line of text.split('\n')) {
    const m = decl.exec(line);
    if (m) {
      const open = offset + m[0].length;
      const close = text.indexOf(')', open);
      if (close < 0 || text.slice(open, close) !== fix.from) return null;
      return { from: open, to: close, insert: fix.to };
    }
    offset += line.length + 1;
  }
  return null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Icon checks as in `opsdraw validate`: bare names must be Mermaid built-ins, `lucide:` names
 * must exist in the bundled set, and other prefixes are user-imported packs and are accepted.
 */
export function iconChecker(lucideNames: Iterable<string>): Required<ProblemOptions> {
  const names = [...lucideNames];
  const lucide = new Set(names);
  return {
    knownIcons(ref) {
      const { prefix, name } = parseIconRef(ref);
      if (prefix === null) return Object.hasOwn(BUILTIN_TO_LUCIDE, name);
      return prefix !== 'lucide' || lucide.has(name);
    },
    iconCandidates: [...Object.keys(BUILTIN_TO_LUCIDE), ...names.map((n) => `lucide:${n}`)],
  };
}
