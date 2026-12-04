import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Accessibility checks with axe-core (UX decision D39, issue #13). Each test brings the app into a
 * state people actually see and fails on any `serious` or `critical` violation that is not listed
 * in KNOWN_EXCEPTIONS below.
 */

/**
 * Violations we know about and accept for now, one entry per axe rule id. Each entry says why,
 * where, and which issue removes it; delete the entry when that issue lands. An exception only
 * covers elements matching its `targets` selectors, so the same rule still fails anywhere else.
 */
// None today. Canvas nodes and edges are not focusable yet (React Flow's keyboard support is
// switched off until #14), so axe does not ask for their names; #14 may surface new findings.
const KNOWN_EXCEPTIONS: Record<string, { why: string; targets: RegExp }> = {};

/** Only these impacts fail the run; `minor` and `moderate` findings are left to review. */
const FAILING_IMPACTS = new Set(['serious', 'critical']);

async function checkA11y(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const failures = results.violations.flatMap((v) => {
    if (!FAILING_IMPACTS.has(v.impact ?? '')) return [];
    const known = KNOWN_EXCEPTIONS[v.id];
    return v.nodes
      .filter((n) => !known || !known.targets.test(n.target.join(' ')))
      .map((n) => `${v.id} (${v.impact}): ${n.target.join(' ')}\n    ${n.failureSummary}`);
  });
  expect(failures, failures.join('\n')).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('opsdraw:language')) localStorage.setItem('opsdraw:language', 'en');
  });
});

async function openApp(page: Page) {
  await page.goto('/');
  await expect(page.locator('.react-flow__node')).toHaveCount(9);
  // The startup layout is written back as @pos lines; wait so axe sees the settled screen.
  await expect(page.locator('.cm-content')).toContainText('%% @pos api', { timeout: 30_000 });
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });

    test('main screen', async ({ page }) => {
      await openApp(page);
      await checkA11y(page);
    });

    test('command palette open', async ({ page }) => {
      await openApp(page);
      await page.keyboard.press('ControlOrMeta+K');
      await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
      await checkA11y(page);
    });

    test('inspector showing a selected node', async ({ page }) => {
      await openApp(page);
      const node = page.locator('.react-flow__node').filter({ hasText: 'Load balancer' });
      await node.click();
      await expect(node).toHaveClass(/selected/);
      await expect(page.locator('.inspector label', { hasText: 'Label' })).toBeVisible();
      await checkA11y(page);
    });

    test('Mermaid preview', async ({ page }) => {
      await openApp(page);
      await page.getByRole('tab', { name: 'Mermaid preview' }).click();
      await expect(page.getByTestId('preview-svg').locator('> svg')).toBeVisible();
      await checkA11y(page);
    });

    test('Hebrew, right to left', async ({ page }) => {
      await openApp(page);
      await page.getByRole('combobox', { name: 'Language' }).selectOption('he');
      await expect(page.locator('.app')).toHaveAttribute('dir', 'rtl');
      await checkA11y(page);
    });
  });
}
