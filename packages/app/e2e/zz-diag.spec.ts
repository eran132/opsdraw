/* eslint-disable */
import { test, expect } from '@playwright/test';
test.use({ viewport: { width: 1600, height: 900 } });
const EDGES = `architecture-beta
  service a(server)[Alpha]
  service b(database)[Beta]
  service c(disk)[Gamma]
  a:R -[reads]-> L:b
  b:B --> T:c
  %% @pos a 40 40
  %% @pos b 400 40
  %% @pos c 400 320
`;
const describe = (el: Element | null) =>
  el ? `${el.tagName}.${(el.className || '').toString().slice(0, 60)}` : 'null';
test('DIAG focus after node click', async ({ page }) => {
  const sel: string[] = [];
  page.on('console', (m) => m.text().startsWith('SELSET') && sel.push(m.text()));
  await page.goto('/');
  await page.evaluate(() => {
    const w = window as any;
    w.log = [];
    const d = (el: any) =>
      el ? `${el.tagName}.${String(el.className || '').slice(0, 50)}` : 'null';
    for (const t of ['mousedown', 'focusin', 'keydown', 'keyup', 'click'])
      document.addEventListener(
        t,
        (e: any) =>
          w.log.push(
            `${t} target=${d(e.target)} prevented=${e.defaultPrevented} active=${d(document.activeElement)}${e.key ? ' key=' + e.key + ' meta=' + e.metaKey + ' ctrl=' + e.ctrlKey + ' shift=' + e.shiftKey + ' alt=' + e.altKey : ''}`,
          ),
        true,
      );
    for (const t of ['mousedown', 'keydown'])
      window.addEventListener(t, (e: any) =>
        w.log.push(
          `${t}-bubble-end prevented=${e.defaultPrevented} active=${d(document.activeElement)}`,
        ),
      );
  });
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(EDGES);
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  const node = page.locator('.react-flow__node').filter({ hasText: 'Beta' });
  await node.click();
  await expect(node).toHaveClass(/selected/);
  const active1 = await page.evaluate(() => {
    const a = document.activeElement;
    return a ? `${a.tagName}.${a.className}` : 'null';
  });
  const insp1 = await page.locator('.inspector').innerText();
  await page.keyboard.press('Escape');
  const insp2 = await page.locator('.inspector').innerText();
  if (insp1.includes('Select a node')) console.log('SELLOG\n' + sel.join('\n'));
  console.log(
    'INSPECTOR before=' +
      JSON.stringify(insp1.slice(0, 40)) +
      ' after=' +
      JSON.stringify(insp2.slice(0, 40)),
  );
  await page.waitForTimeout(500);
  const field = await page.locator('.react-flow__node.selected').count();
  const active2 = await page.evaluate(() => {
    const a = document.activeElement;
    return a ? `${a.tagName}.${a.className}` : 'null';
  });
  const log = await page.evaluate(() => (window as any).log.join('\n'));
  console.log(
    `DIAG platform=${process.platform}\nafter click active=${active1}\nfield=${field} after F2 active=${active2}\n${log}`,
  );
  void describe;
});
