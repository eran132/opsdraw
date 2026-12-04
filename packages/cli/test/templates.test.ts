import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  GENERIC_CATALOG,
  absoluteRects,
  lintDiagram,
  parseArchitecture,
  serializeArchitecture,
} from '@opsdraw/core';
import { createIconChecker } from '../src/icons';

/**
 * The app's starter templates (UX-DECISIONS D10) are shipped as files people copy, so they have to
 * be as clean as a diagram can be: `opsdraw validate --strict` passes, the text is exactly what
 * OpsDraw would write, and they draw only from the Tier 1 and Tier 2 catalog of
 * docs/design/INFRA-COMPONENTS.md.
 */

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(pkgDir, '../..');
const entry = path.join(pkgDir, 'dist', 'index.js');
const templatesDir = path.join(repoRoot, 'packages/app/src/templates');
const files = readdirSync(templatesDir)
  .filter((f) => f.endsWith('.mmd'))
  .sort();
const read = (f: string) => readFileSync(path.join(templatesDir, f), 'utf8');

/** Tier 1 and Tier 2 icons of INFRA-COMPONENTS.md that are not in GENERIC_CATALOG yet. */
const TIER_ICONS = [
  'lucide:cloud-cog',
  'lucide:arrow-right-left',
  'lucide:globe',
  'lucide:calendar-clock',
  'lucide:layers',
  'lucide:package-open',
  'lucide:database-zap',
  'lucide:badge-check',
  'lucide:git-fork',
  'lucide:layout-dashboard',
  'lucide:sparkles',
  'lucide:credit-card',
  'lucide:plug',
  'lucide:landmark',
  'lucide:share-2',
  'lucide:cable',
  'lucide:wifi',
  'lucide:ethernet-port',
  'lucide:route',
  'lucide:copy',
  'lucide:app-window',
  'lucide:square-terminal',
  'lucide:file-cog',
  'lucide:timer',
  'lucide:cog',
  'lucide:gauge',
  'lucide:git-pull-request',
  'lucide:funnel',
  'lucide:clock',
  'lucide:waves',
  'lucide:scan-eye',
  'lucide:list-checks',
  'lucide:file-text',
  'lucide:vault',
  'lucide:shield-check',
  'lucide:chart-no-axes-gantt',
  'lucide:siren',
  'lucide:flag',
  'lucide:file-code',
  'lucide:brain',
  'lucide:microchip',
  'lucide:bot',
  'lucide:radar',
  'lucide:server-cog',
  'lucide:monitor-cog',
  'lucide:building-2',
  'lucide:battery-charging',
  'lucide:cctv',
  'lucide:memory-stick',
  'lucide:house',
  'lucide:clapperboard',
  'lucide:gamepad-2',
];
const ALLOWED = new Set([
  ...GENERIC_CATALOG.flatMap((c) => c.icons.map((i) => i.ref)),
  ...TIER_ICONS,
]);

beforeAll(() => {
  if (!existsSync(entry)) execSync('npm run build -w opsdraw', { cwd: repoRoot, stdio: 'inherit' });
}, 120_000);

describe('templates', () => {
  it('six of them ship', () => {
    expect(files).toEqual([
      'data-platform.mmd',
      'event-driven.mmd',
      'homelab.mmd',
      'hybrid-cloud.mmd',
      'kubernetes-platform.mmd',
      'three-tier-web-app.mmd',
    ]);
  });

  it('pass opsdraw validate --strict with no warnings', () => {
    const r = spawnSync(
      process.execPath,
      [entry, 'validate', '--strict', ...files.map((f) => path.join(templatesDir, f))],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toMatch(/\bwarning\b/);
    expect(r.stdout.match(/: ok \(/g)).toHaveLength(files.length);
  });

  describe.each(files)('%s', (file) => {
    const text = read(file);
    const { diagram, errors } = parseArchitecture(text);

    it('parses, has a title, and lints clean', () => {
      expect(errors).toEqual([]);
      expect(diagram.title).toBeTruthy();
      const checker = createIconChecker()!;
      const issues = lintDiagram(diagram, {
        knownIcons: checker.knownIcons,
        iconCandidates: checker.candidates,
        source: text,
      });
      // GitHub only draws the five built-in icons; that note is expected and is not a problem.
      expect(issues.filter((i) => i.code !== 'github-icons')).toEqual([]);
    });

    it('round-trips: the file is exactly what OpsDraw writes', () => {
      expect(serializeArchitecture(diagram)).toBe(text);
      expect(serializeArchitecture(parseArchitecture(serializeArchitecture(diagram)).diagram)).toBe(
        text,
      );
    });

    it('uses only Tier 1 and Tier 2 icons', () => {
      const icons = diagram.nodes.flatMap((n) => (n.icon ? [n.icon] : []));
      expect(icons.filter((i) => !ALLOWED.has(i))).toEqual([]);
    });

    it('is laid out: every node placed, no two services overlap, children inside groups', () => {
      for (const n of diagram.nodes) expect(diagram.layout[n.id], n.id).toBeDefined();
      const rects = absoluteRects(diagram);
      const services = diagram.nodes.filter((n) => n.kind === 'service');
      for (const a of services)
        for (const b of services) {
          if (a.id >= b.id) continue;
          const r = rects.get(a.id)!;
          const q = rects.get(b.id)!;
          const apart =
            r.x + r.w <= q.x || q.x + q.w <= r.x || r.y + r.h <= q.y || q.y + q.h <= r.y;
          expect(apart, `${a.id} overlaps ${b.id}`).toBe(true);
        }
      for (const n of diagram.nodes) {
        if (!n.parent) continue;
        const c = rects.get(n.id)!;
        const g = rects.get(n.parent)!;
        const inside = c.x >= g.x && c.y >= g.y && c.x + c.w <= g.x + g.w && c.y + c.h <= g.y + g.h;
        expect(inside, `${n.id} outside ${n.parent}`).toBe(true);
      }
    });

    it('uses each side of a node for one edge at most', () => {
      const used = new Set<string>();
      for (const e of diagram.edges)
        for (const key of [`${e.from}:${e.fromSide}`, `${e.to}:${e.toSide}`]) {
          expect(used.has(key), key).toBe(false);
          used.add(key);
        }
    });
  });
});
