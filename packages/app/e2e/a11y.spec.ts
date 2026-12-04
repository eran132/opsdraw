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

/**
 * Reduced motion (UX decision D38, issue #12, WCAG 2.3.3): a fit the user asks for glides, unless
 * the OS asks for reduced motion, when it jumps straight to the end.
 */
test.describe('reduced motion', () => {
  const zoom = (page: Page) =>
    page
      .locator('.react-flow__viewport')
      .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);

  /** Zooms to 100%, then presses Shift+1 and returns every distinct view transform drawn after. */
  async function framesOfFit(page: Page) {
    await openApp(page);
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + 8, pane.y + 8);
    await page.keyboard.press('Shift+Digit0');
    await expect.poll(() => zoom(page)).toBeCloseTo(1, 2);
    await page.evaluate(() => {
      const el = document.querySelector('.react-flow__viewport')!;
      const w = window as unknown as { fitFrames: string[]; fitDone: boolean };
      w.fitFrames = [];
      w.fitDone = false;
      const start = performance.now();
      const tick = () => {
        w.fitFrames.push(getComputedStyle(el).transform);
        if (performance.now() - start < 800) requestAnimationFrame(tick);
        else w.fitDone = true;
      };
      requestAnimationFrame(tick);
    });
    await page.keyboard.press('Shift+Digit1');
    await page.waitForFunction(() => (window as unknown as { fitDone: boolean }).fitDone);
    // The fitted zoom differs from 100%, so the view did move.
    expect(await zoom(page)).not.toBeCloseTo(1, 2);
    const frames = await page.evaluate(
      () => (window as unknown as { fitFrames: string[] }).fitFrames,
    );
    return [...new Set(frames)];
  }

  test('Shift+1 jumps to the fitted view without animating', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const frames = await framesOfFit(page);
    // At most the view before the key press and the fitted view: no frame in between.
    expect(frames.length).toBeLessThanOrEqual(2);
  });

  test('Shift+1 glides to the fitted view when motion is allowed', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const frames = await framesOfFit(page);
    expect(frames.length).toBeGreaterThan(2);
  });
});
