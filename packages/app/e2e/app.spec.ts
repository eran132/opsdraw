import { expect, test, type Locator, type Page } from '@playwright/test';
import JSZip from 'jszip';

/** The sample's first auto layout runs on page load; with several workers busy it can take > 5 s. */
const SAMPLE_LAID_OUT = { timeout: 20_000 };

const SIMPLE = `architecture-beta
  group vpc(cloud)[VPC]
  service web(server)[Web] in vpc
  service db(database)[Orders DB] in vpc
  web:R --> L:db
`;

async function setEditorText(page: Page, text: string) {
  const editor = page.locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(text);
}

/** Opens an app bar menu (File, Export, ...) unless it is already open, and returns it. */
async function openMenu(page: Page, name: string) {
  const trigger = page.getByRole('button', { name, exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  const menu = page.getByRole('menu', { name });
  await expect(menu).toBeVisible();
  return menu;
}

/** Runs a command from an app bar menu, e.g. File → Open…. */
async function menuAction(page: Page, menu: string, item: string | RegExp) {
  await (await openMenu(page, menu)).getByRole('menuitem', { name: item }).click();
}

const canvasNode = (page: Page, label: string) =>
  page.locator('.react-flow__node').filter({ hasText: label });

/** Waits until an element stops moving: the view re-fits for a moment after a change. */
async function holdsStill(locator: Locator) {
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await locator.boundingBox());
      const still = now === last;
      last = now;
      return still;
    })
    .toBe(true);
}

/**
 * Waits until the view has stopped fitting itself to a diagram just loaded or typed, so a test
 * that measures where nodes are on screen measures where they stay.
 */
async function canvasSettled(page: Page) {
  await holdsStill(page.locator('.react-flow__node').first());
}

/** Clicks a node and waits until it shows as selected, as a person would see before typing. */
async function selectNode(page: Page, label: string) {
  const node = canvasNode(page, label);
  await node.click();
  await expect(node).toHaveClass(/selected/);
}

/**
 * Reads a stored draft straight from the browser's database, which tells "nothing stored" apart
 * from "not offered yet". The app creates the database on load, so by the time a test runs it
 * exists (opening a database that does not exist would create it empty, without the store).
 */
function readDraft(page: Page, key: string) {
  return page.evaluate(
    (key) =>
      new Promise<unknown>((resolve, reject) => {
        const open = indexedDB.open('opsdraw/drafts');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('drafts')) {
            db.close();
            resolve(undefined);
            return;
          }
          const get = db.transaction('drafts').objectStore('drafts').get(key);
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            db.close();
            resolve(get.result);
          };
        };
      }),
    key,
  );
}

test.beforeEach(async ({ page }) => {
  // Start in English unless a test switched language (survives reloads within a test).
  await page.addInitScript(() => {
    if (!localStorage.getItem('opsdraw:language')) localStorage.setItem('opsdraw:language', 'en');
  });
});

test.describe('smoke', () => {
  test('fits the whole diagram into the canvas at laptop size', async ({ page }) => {
    // The desktop app opens at 1280x760, where the canvas pane is narrow.
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    const pane = (await page.locator('.react-flow').boundingBox())!;
    await expect
      .poll(async () => {
        const boxes = await page
          .locator('.react-flow__node')
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
        return boxes.every(
          (b) =>
            b.left >= pane.x - 1 &&
            b.top >= pane.y - 1 &&
            b.right <= pane.x + pane.width + 1 &&
            b.bottom <= pane.y + pane.height + 1,
        );
      })
      .toBe(true);
  });

  test('loads the sample diagram without errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto('/');
    await expect(page).toHaveTitle(/OpsDraw/);
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await expect(canvasNode(page, 'Load balancer')).toBeVisible();
    await expect(page.locator('.react-flow__edge')).toHaveCount(6);
    // The sample gets an automatic layout on start, written back as @pos lines.
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    expect(errors).toEqual([]);
  });
});

test.describe('text and canvas stay in sync', () => {
  test('typing Mermaid updates the canvas', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(canvasNode(page, 'Orders DB')).toBeVisible();
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  });

  test('syntax errors are reported with line numbers and the canvas keeps the last good version', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await page.keyboard.insertText('  oops this is wrong\n');
    await expect(page.locator('.problems')).toContainText('Line 6');
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });

  test('dropping an icon from the palette adds a service to the text', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    const tile = page.locator('.palette .tile[title="Firewall"]');
    const pane = page.locator('.react-flow__pane');
    const box = (await pane.boundingBox())!;
    // Playwright's dragTo doesn't reliably drive HTML5 drag-and-drop onto the canvas, so the
    // real drag events are dispatched with a shared DataTransfer.
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await tile.dispatchEvent('dragstart', { dataTransfer });
    const at = { clientX: box.x + box.width - 80, clientY: box.y + box.height - 80 };
    await pane.dispatchEvent('dragover', { dataTransfer, ...at });
    await pane.dispatchEvent('drop', { dataTransfer, ...at });
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await expect(page.locator('.cm-content')).toContainText(
      'service firewall(lucide:brick-wall)[Firewall]',
    );
  });

  test('editing a label in the inspector rewrites the file', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await selectNode(page, 'Web');
    const label = page.locator('.inspector label', { hasText: 'Label' }).locator('input');
    await label.fill('Storefront');
    await expect(page.locator('.cm-content')).toContainText(
      'service web(server)[Storefront] in vpc',
    );
  });

  test('deleting a node removes it and its connections', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await selectNode(page, 'Orders DB');
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    // The editor syncs one render after the canvas, so use retrying assertions.
    await expect(page.locator('.cm-content')).not.toContainText('service db');
    await expect(page.locator('.cm-content')).not.toContainText('--> L:db');
  });

  test('moving a service out of its group un-nests it', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    const node = canvasNode(page, 'Web');
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    // The view re-fits for a moment after the text changes; grab the node once it holds still.
    await holdsStill(node);
    const from = (await node.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(pane.x + pane.width - 60, pane.y + pane.height - 60, { steps: 12 });
    await page.mouse.up();
    await expect(page.locator('.cm-content')).toContainText('service web(server)[Web]\n');
    await expect(page.locator('.cm-content')).not.toContainText('[Web] in vpc');
  });

  test('flowcharts can be converted into architecture diagrams', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, 'flowchart LR\n  a[Client] --> b[(Postgres)]\n');
    await page.getByRole('button', { name: 'Convert to architecture' }).click();
    await expect(page.locator('.cm-content')).toContainText('architecture-beta');
    await expect(page.locator('.cm-content')).toContainText('service b(database)[Postgres]');
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
  });
});

test.describe('mermaid compatibility', () => {
  test('the real Mermaid renderer draws the file', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    // The diagram's root <svg>; Mermaid nests more <svg>s inside for icons.
    const svg = page.getByTestId('preview-svg').locator('> svg');
    await expect(svg).toBeVisible();
    await expect(svg).toContainText('Load balancer');
    await expect(page.locator('.preview-error')).toHaveCount(0);
  });

  test('the preview shows how GitHub and other Mermaid renderers will draw it', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    await expect(page.getByTestId('preview-svg').locator('> svg')).toContainText('Jobs queue');
  });

  test('"As GitHub renders it" drops icon packs, and the setting survives a reload', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(
      page,
      `architecture-beta
  service queue(lucide:list-ordered)[Jobs queue]
  service db(database)[Orders DB]
  queue:R --> L:db
`,
    );
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    const svg = page.getByTestId('preview-svg').locator('> svg');
    // Mermaid draws icons it can't find as a "?" tile, which is what GitHub shows for pack icons.
    const placeholders = svg.locator('tspan').filter({ hasText: /^\?$/ });
    const toggle = page.getByRole('button', { name: 'As GitHub renders it' });

    await expect(svg).toContainText('Jobs queue');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(placeholders).toHaveCount(0);
    await expect(page.getByTestId('github-preview-note')).toHaveCount(0);

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(placeholders).toHaveCount(1);
    await expect(svg).toContainText('Orders DB');
    await expect(page.getByTestId('github-preview-note')).toHaveText(
      "GitHub can't draw 1 icon in this diagram; it shows as a question mark.",
    );

    // The setting is kept. After a reload the sample is back: six of its icons come from Lucide.
    await page.reload();
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(svg).toContainText('Load balancer');
    await expect(placeholders).toHaveCount(6);
    await expect(page.getByTestId('github-preview-note')).toContainText("can't draw 6 icons");

    // Keyboard: Space turns it off again.
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(placeholders).toHaveCount(0);
  });
});

test.describe('export', () => {
  async function readDownload(page: Page, item: string) {
    const download = page.waitForEvent('download');
    await menuAction(page, 'Export', item);
    const file = await download;
    const chunks: Buffer[] = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk as Buffer);
    return { name: file.suggestedFilename(), bytes: Buffer.concat(chunks) };
  }

  test.beforeEach(async ({ page }) => {
    // Use the <input type=file> path so Playwright can choose files.
    await page.addInitScript(() => {
      delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    });
  });

  test('SVG and PNG exports match the canvas and reopen as the same diagram', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    const original = await page.evaluate(() =>
      [...document.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'),
    );

    const svg = await readDownload(page, 'Export SVG');
    expect(svg.name).toBe('untitled.svg');
    const svgText = svg.bytes.toString('utf8');
    expect(svgText).toMatch(/^<svg/);
    expect(svgText).not.toContain('foreignObject');
    expect(svgText).toContain('>Load balancer</text>');
    expect(svgText).toContain('<metadata id="opsdraw-source"');
    // Well-formed XML, as other tools (Inkscape, Confluence, Typora) need.
    const parseError = await page.evaluate(
      (t) =>
        new DOMParser().parseFromString(t, 'image/svg+xml').querySelector('parsererror')
          ?.textContent ?? null,
      svgText,
    );
    expect(parseError).toBeNull();

    const png = await readDownload(page, 'Export PNG');
    expect(png.name).toBe('untitled.png');
    // The PNG still decodes after the source chunk is inserted.
    const size = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      return { w: img.naturalWidth, h: img.naturalHeight };
    }, png.bytes.toString('base64'));
    expect(size.w).toBeGreaterThan(100);

    for (const f of [
      { name: 'diagram.svg', mimeType: 'image/svg+xml', buffer: svg.bytes },
      { name: 'diagram.png', mimeType: 'image/png', buffer: png.bytes },
    ]) {
      await setEditorText(page, 'architecture-beta\n');
      page.once('dialog', (d) => void d.accept());
      const chooser = page.waitForEvent('filechooser');
      await menuAction(page, 'File', 'Open…');
      await (await chooser).setFiles(f);
      await expect(page.locator('.react-flow__node')).toHaveCount(9);
      await expect(page.locator('.file-name')).toContainText('diagram.mmd');
      // The editor updates one render after the canvas, so poll.
      await expect
        .poll(() =>
          page.evaluate(() =>
            [...document.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'),
          ),
        )
        .toBe(original);
    }
  });

  test('isometric SVG and PNG exports embed the source and reopen as the same diagram', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    const original = await page.evaluate(() =>
      [...document.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'),
    );

    const svg = await readDownload(page, 'Isometric SVG');
    expect(svg.name).toBe('untitled-iso.svg');
    const svgText = svg.bytes.toString('utf8');
    expect(svgText).toMatch(/^<svg/);
    expect(svgText).toContain('<metadata id="opsdraw-source"');
    expect(svgText).toContain('%% @pos api');
    expect(svgText).toContain('class="block"');
    expect(svgText).toContain('>Load balancer</text>');
    const parseError = await page.evaluate(
      (t) =>
        new DOMParser().parseFromString(t, 'image/svg+xml').querySelector('parsererror')
          ?.textContent ?? null,
      svgText,
    );
    expect(parseError).toBeNull();

    const png = await readDownload(page, 'Isometric PNG');
    expect(png.name).toBe('untitled-iso.png');
    expect(png.bytes.includes(Buffer.from('opsdraw-source'))).toBe(true);

    for (const f of [
      { name: 'iso.svg', mimeType: 'image/svg+xml', buffer: svg.bytes },
      { name: 'iso.png', mimeType: 'image/png', buffer: png.bytes },
    ]) {
      await setEditorText(page, 'architecture-beta\n');
      page.once('dialog', (d) => void d.accept());
      const chooser = page.waitForEvent('filechooser');
      await menuAction(page, 'File', 'Open…');
      await (await chooser).setFiles(f);
      await expect(page.locator('.react-flow__node')).toHaveCount(9);
      await expect
        .poll(() =>
          page.evaluate(() =>
            [...document.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'),
          ),
        )
        .toBe(original);
    }
  });

  test('images without an embedded diagram are refused politely', async ({ page }) => {
    await page.goto('/');
    const chooser = page.waitForEvent('filechooser');
    await menuAction(page, 'File', 'Open…');
    await (
      await chooser
    ).setFiles({
      name: 'random.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    });
    await expect(page.locator('.statusbar')).toContainText('no embedded OpsDraw diagram');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
  });
});

test.describe('infrastructure as code', () => {
  test('imports Terraform into nested groups', async ({ page }) => {
    await page.goto('/');
    const chooser = page.waitForEvent('filechooser');
    await menuAction(page, 'File', /Import infrastructure/);
    await (
      await chooser
    ).setFiles({
      name: 'main.tf',
      mimeType: 'text/plain',
      buffer: Buffer.from(`
        resource "aws_vpc" "main" {}
        resource "aws_subnet" "app" { vpc_id = aws_vpc.main.id }
        resource "aws_instance" "api" { subnet_id = aws_subnet.app.id }
        resource "aws_db_instance" "orders" { subnet = aws_subnet.app.id }
        resource "aws_lb" "public" { target = aws_instance.api.id }
      `),
    });
    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await expect(page.locator('.cm-content')).toContainText(
      'group app(lucide:network)[app] in main',
    );
    await expect(page.locator('.cm-content')).toContainText('service api(server)[api] in app');
    await expect(page.locator('.cm-content')).toContainText(
      'service orders(database)[orders] in app',
    );
  });
});

test.describe('internationalization', () => {
  test('Hebrew switches the UI to right-to-left and keeps code left-to-right', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('combobox', { name: 'Language' }).selectOption('he');
    // Direction is scoped to the app root, so the editor can be embedded in another page.
    const app = page.locator('.app');
    await expect(app).toHaveAttribute('dir', 'rtl');
    await expect(app).toHaveAttribute('lang', 'he');
    await expect(page.locator('html')).toHaveAttribute('lang', 'he');
    expect(await page.locator('html').getAttribute('dir')).toBeNull();
    await expect(page.locator('.editor-code')).toHaveAttribute('dir', 'ltr');
    await expect(page.locator('.canvas')).toHaveAttribute('dir', 'ltr');
    // The palette sits on the right in right-to-left layouts, the inspector on the left.
    const palette = (await page.locator('.palette').boundingBox())!;
    const inspector = (await page.locator('.inspector').boundingBox())!;
    expect(palette.x).toBeGreaterThan(inspector.x);
    // Menus are translated too.
    const exportMenu = await openMenu(page, 'ייצוא');
    await expect(exportMenu.getByRole('menuitem', { name: 'ייצוא SVG' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(exportMenu).toBeHidden();
    await page.reload();
    await expect(app).toHaveAttribute('dir', 'rtl');
    await page.getByRole('combobox', { name: 'שפה' }).selectOption('en');
    await expect(app).toHaveAttribute('dir', 'ltr');
  });

  test.describe('on a Hebrew system', () => {
    test.use({ locale: 'he-IL' });

    test('starts in English until the user picks a language', async ({ page }) => {
      // Undo the suite's English seed so the app sees a first launch on a Hebrew system.
      await page.addInitScript(() => localStorage.removeItem('opsdraw:language'));
      await page.goto('/');
      expect(await page.evaluate(() => navigator.language)).toBe('he-IL');
      const app = page.locator('.app');
      await expect(app).toHaveAttribute('lang', 'en');
      await expect(app).toHaveAttribute('dir', 'ltr');
      await expect(page.getByRole('combobox', { name: 'Language' })).toHaveValue('en');
    });

    test('ignores a language auto-saved by 0.1.3 and earlier, but remembers a real choice', async ({
      page,
    }) => {
      await page.addInitScript(() => {
        localStorage.removeItem('opsdraw:language');
        // What older versions stored after detecting the system language.
        if (!sessionStorage.getItem('seeded')) {
          localStorage.setItem('opsdraw:lang', 'he');
          sessionStorage.setItem('seeded', '1');
        }
      });
      await page.goto('/');
      const app = page.locator('.app');
      await expect(app).toHaveAttribute('lang', 'en');
      // Picking a language is saved and survives a reload.
      await page.getByRole('combobox', { name: 'Language' }).selectOption('de');
      await expect(app).toHaveAttribute('lang', 'de');
      expect(await page.evaluate(() => localStorage.getItem('opsdraw:language'))).toBe('de');
    });
  });
});

test.describe('vendor icon packs', () => {
  test('imports a pack locally and strips active content', async ({ page }) => {
    const zip = new JSZip();
    zip.file(
      'Icons/48/Arch_Example-Service_48.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><script>window.__pwned=1</script>' +
        '<rect id="bg" width="48" height="48" fill="url(#g)" onload="window.__pwned=2"/></svg>',
    );
    zip.file(
      'Icons/16/Arch_Example-Service_16.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"/>',
    );
    const buffer = await zip.generateAsync({ type: 'nodebuffer' });

    await page.goto('/');
    await page.getByRole('button', { name: 'Icon packs…' }).click();
    const dialog = page.locator('dialog');
    await dialog.locator('label', { hasText: 'Prefix' }).locator('input').fill('acme');
    await dialog
      .locator('input[type=file]')
      .setInputFiles({ name: 'acme.zip', mimeType: 'application/zip', buffer });
    const importButton = dialog.getByRole('button', { name: 'Import' });
    await expect(importButton).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    await importButton.click();
    await expect(dialog).toContainText('Imported 1 icons as "acme:"');
    await dialog.getByRole('button', { name: 'Close' }).click();

    await page.locator('.palette-search').fill('example');
    const tile = page.locator('.palette .tile[title="Example service"]');
    await expect(tile).toBeVisible();
    expect(await tile.innerHTML()).not.toMatch(/script|onload/i);
    expect(await page.evaluate(() => (window as { __pwned?: number }).__pwned)).toBeUndefined();
  });
});

/** The whole editor text; CodeMirror only renders the lines in view. */
const editorDoc = (page: Page) =>
  page.evaluate(() => {
    type Doc = { state: { doc: { toString(): string } } };
    const content = document.querySelector('.cm-content') as
      (Element & { cmTile?: { root?: { view?: Doc } } }) | null;
    const view = content?.cmTile?.root?.view;
    if (view) return view.state.doc.toString();
    return [...document.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n');
  });

const PLACED = `architecture-beta
  service a(server)[Alpha]
  service b(database)[Beta]
  service c(disk)[Gamma]
  %% @pos a 40 40
  %% @pos b 240 160
  %% @pos c 120 320
`;

async function selectAllThree(page: Page) {
  await selectNode(page, 'Alpha');
  await canvasNode(page, 'Beta').click({ modifiers: ['Shift'] });
  await canvasNode(page, 'Gamma').click({ modifiers: ['Shift'] });
}

test.describe('arranging nodes', () => {
  test('shift-click selects several nodes and aligns their left edges', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await selectAllThree(page);
    const inspector = page.locator('.inspector');
    await expect(inspector.locator('h2')).toHaveText('3 selected');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(3);
    await inspector.getByRole('button', { name: 'Align left' }).click();
    await expect.poll(() => editorDoc(page)).toContain('%% @pos b 40 160');
    const doc = await editorDoc(page);
    expect(doc).toContain('%% @pos a 40 40');
    expect(doc).toContain('%% @pos c 40 320');
  });

  test('shift-drag draws a selection box around several nodes', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    // The box must start and end on empty canvas: a shift-press on a node toggles that node
    // instead of drawing a box, and just outside the pane are the dividers and the editor. After
    // fitView the nodes can touch the pane edge (how close depends on the platform's fonts), so
    // zoom out first to get a margin on every side.
    const zoomOut = page.locator('.react-flow__controls-zoomout');
    // Typing keeps the view of the sample diagram the page opened with; fit this one first.
    const flow = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(flow.x + 8, flow.y + 8);
    await page.keyboard.press('Shift+Digit1');
    await holdsStill(canvasNode(page, 'Gamma'));
    await zoomOut.click();
    await zoomOut.click();
    await holdsStill(canvasNode(page, 'Gamma'));
    const boxes = await Promise.all(
      ['Alpha', 'Beta', 'Gamma'].map(async (l) => (await canvasNode(page, l).boundingBox())!),
    );
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    const left = Math.min(...boxes.map((b) => b.x)) - 16;
    const top = Math.min(...boxes.map((b) => b.y)) - 16;
    const right = Math.max(...boxes.map((b) => b.x + b.width)) + 16;
    const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + 16;
    expect(left, 'box starts inside the pane').toBeGreaterThan(pane.x);
    expect(top, 'box starts inside the pane').toBeGreaterThan(pane.y);
    expect(right, 'box ends inside the pane').toBeLessThan(pane.x + pane.width);
    expect(bottom, 'box ends inside the pane').toBeLessThan(pane.y + pane.height);
    const under = (x: number, y: number) =>
      page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className ?? '', [x, y] as [
        number,
        number,
      ]);
    expect(await under(left, top), 'box starts on empty canvas').toContain('react-flow__pane');
    await page.keyboard.down('Shift');
    await page.mouse.move(left, top);
    await page.mouse.down();
    await page.mouse.move(right, bottom, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect(page.locator('.inspector h2')).toHaveText('3 selected');
  });

  test('distributes three nodes evenly and disables alignment across groups', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await selectAllThree(page);
    await page.getByRole('button', { name: 'Distribute vertically' }).click();
    // Alpha (top) and Gamma (bottom) stay; Beta lands so both gaps are equal.
    await expect.poll(() => editorDoc(page)).not.toContain('%% @pos b 240 160');
    const doc = await editorDoc(page);
    expect(doc).toContain('%% @pos a 40 40');
    expect(doc).toContain('%% @pos c 120 320');
    // Same-sized boxes: Beta's top lands halfway between Alpha's and Gamma's.
    expect(doc).toContain('%% @pos b 240 180');

    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await canvasNode(page, 'VPC').locator('.arch-group-title').click();
    await canvasNode(page, 'Web').click({ modifiers: ['Shift'] });
    await expect(page.locator('.inspector h2')).toHaveText('2 selected');
    await expect(page.getByRole('button', { name: 'Align left' })).toBeDisabled();
    await expect(page.locator('.inspector')).toContainText('same group');
  });

  test('arrow keys nudge the selection by 8px, Shift by 1px, as one undo step', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await selectNode(page, 'Alpha');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => editorDoc(page)).toContain('%% @pos a 48 40');
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => editorDoc(page)).toContain('%% @pos a 48 41');

    // A quick burst is committed once, so a single undo reverts all of it.
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => editorDoc(page)).toContain('%% @pos a 32 33');
    await page.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => editorDoc(page)).toContain('%% @pos a 48 41');

    // Arrow keys in the editor move the cursor, not the node.
    await page.locator('.cm-content').click();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(600);
    expect(await editorDoc(page)).toContain('%% @pos a 48 41');
  });
});

test.describe('GitHub compatibility', () => {
  test('warns about pack icons and swaps in built-ins where it can', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    const hint = page.getByTestId('github-icons-hint');
    await expect(hint).toContainText('GitHub and GitLab draw only the built-in icons');
    await hint.getByRole('button', { name: 'Use built-in icons where possible' }).click();
    await expect.poll(() => editorDoc(page)).toContain('service cdn(internet)[CDN]');
    const doc = await editorDoc(page);
    // Icons with no close built-in are left alone, and positions are kept.
    expect(doc).toContain('service users(lucide:users)[Users]');
    expect(doc).toContain('%% @pos api');
    await expect(hint).toBeVisible();

    await setEditorText(page, SIMPLE);
    await expect(page.getByTestId('preview-svg').locator('> svg')).toContainText('Orders DB');
    await expect(hint).toHaveCount(0);
  });
});

test.describe('problems', () => {
  const WARNED = `architecture-beta
  service web(server)[Web]
  service api(lucide:servr)[API]
  service db(database)[Orders DB]
  service cache(database)[Cache]
  web:R --> L:api
  api:R --> L:db
  api:R --> L:cache
`;

  /** The text of the line the editor's cursor is on. */
  const cursorLine = (page: Page) => page.locator('.cm-activeLine').innerText();

  test('a lint warning shows in Problems, in the gutter and on the node', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, WARNED);
    const problems = page.locator('.problems');
    const unknown = problems.getByRole('button', { name: /Line 3 · "api" uses unknown icon/ });
    await expect(unknown).toBeVisible();
    await expect(unknown).toContainText('Warning:');
    // Port conflicts are a GitHub (Mermaid compatibility) problem.
    await expect(problems.getByRole('group', { name: 'GitHub' })).toContainText(
      '2 edges use the right (R) side of "api"',
    );
    await expect(problems.locator('.count-badge')).toContainText('3');
    await expect(page.locator('.cm-gutter-lint .cm-lint-marker-warning')).toHaveCount(1);
    const badge = canvasNode(page, 'API').locator('.node-problem');
    await expect(badge).toHaveAttribute('data-tooltip', /unknown icon "lucide:servr"/);
    await expect(canvasNode(page, 'Web').locator('.node-problem')).toHaveCount(0);
    // The badge leaves the node's size alone and a click on it still selects the node.
    await badge.click();
    await expect(canvasNode(page, 'API')).toHaveClass(/selected/);
  });

  test('clicking a problem selects its line, and the arrow keys move between rows', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, WARNED);
    const row = page.locator('.problem-go').first();
    await expect(row).toContainText('Line 3');
    await row.click();
    await expect(page.locator('.cm-content')).toBeFocused();
    expect(await cursorLine(page)).toContain('service api(lucide:servr)[API]');
    await page.locator('.problem-go').first().focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.problem-go').nth(1)).toBeFocused();
  });

  test('a quick fix changes the text and can be undone', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, WARNED);
    await page.getByRole('button', { name: 'Use lucide:server' }).click();
    await expect.poll(() => editorDoc(page)).toContain('service api(lucide:server)[API]');
    await expect(page.locator('.problems')).not.toContainText('unknown icon');
    await expect(canvasNode(page, 'API').locator('.node-problem')).toHaveAttribute(
      'data-tooltip',
      /right \(R\) side/,
    );
    await expect(page.locator('.cm-content')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => editorDoc(page)).toContain('service api(lucide:servr)[API]');
    await expect(page.locator('.problems')).toContainText('unknown icon');
  });

  test('a parse error dims the canvas, which shows the last valid version', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    const stage = page.locator('.stage-body');
    await expect(stage).not.toHaveAttribute('data-stale');
    await page.keyboard.insertText('  oops this is wrong\n  service extra(server)[Extra]\n');
    const badge = page.getByRole('button', { name: 'Showing the last valid version · 1 problem' });
    await expect(badge).toBeVisible();
    await expect(stage).toHaveAttribute('data-stale', 'true');
    await expect(page.locator('.canvas')).toHaveCSS('opacity', '0.6');
    await expect(page.locator('.problems')).toContainText('Error:');
    await expect(page.locator('.cm-gutter-lint .cm-lint-marker-error')).toHaveCount(1);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);

    await badge.click();
    await expect(page.locator('.cm-content')).toBeFocused();
    expect(await cursorLine(page)).toContain('oops this is wrong');
    // Deleting the selected line fixes the text: the canvas catches up and is no longer dimmed.
    await page.keyboard.press('Delete');
    await expect(badge).toHaveCount(0);
    await expect(stage).not.toHaveAttribute('data-stale');
    await expect(page.locator('.canvas')).toHaveCSS('opacity', '1');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
  });

  test('the dimmed canvas is read-only: drag, delete and the inspector leave the text alone', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await page.keyboard.insertText('  oops this is wrong\n');
    await expect(page.locator('.stage-body')).toHaveAttribute('data-stale', 'true');
    const broken = await editorDoc(page);
    expect(broken).toContain('oops this is wrong');

    // Selection still works.
    await selectNode(page, 'Orders DB');
    await expect(page.locator('.inspector-lock')).toHaveText(
      'Fix the problem in the text to edit the diagram',
    );
    await expect(page.locator('.inspector-fieldset')).toHaveAttribute('disabled', '');
    await expect(page.locator('.inspector input').first()).toBeDisabled();

    // A drag does not move the node, and Delete does not remove it.
    const node = canvasNode(page, 'Orders DB');
    const before = (await node.boundingBox())!;
    // Dragging a node that can't move pans the view instead, so compare it with its neighbour.
    const offset = async () =>
      (await node.boundingBox())!.x - (await canvasNode(page, 'Web').boundingBox())!.x;
    const apart = await offset();
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 120, before.y + 80, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press('Delete');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    expect(await editorDoc(page)).toBe(broken);
    expect(await offset()).toBeCloseTo(apart, 0);

    // The context menu keeps only what looks or navigates.
    await node.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Reveal in code' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /Delete/ })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Connect to…' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(await editorDoc(page)).toBe(broken);

    // Connect to… from the command palette says why instead of opening.
    await page.keyboard.press('ControlOrMeta+K');
    await page.keyboard.type('connect to');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: /^Connect .* to…$/ })).toHaveCount(0);
    await expect(
      page.getByText('Fix the problem in the text to edit the diagram').first(),
    ).toBeVisible();
    expect(await editorDoc(page)).toBe(broken);
  });

  test('warnings do not block saving or exporting', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, WARNED);
    await expect(page.locator('.problems')).toContainText('unknown icon');
    const download = page.waitForEvent('download');
    await menuAction(page, 'Export', 'Export SVG');
    expect((await download).suggestedFilename()).toMatch(/\.svg$/);
  });
});

test.describe('large diagrams', () => {
  test('a 500-service diagram renders and lays out without freezing the page', async ({ page }) => {
    test.setTimeout(180_000);
    const workers: string[] = [];
    page.on('worker', (w) => workers.push(w.url()));
    const groups = 25;
    const perGroup = 20;
    const total = groups * perGroup;
    const lines = ['architecture-beta'];
    for (let g = 0; g < groups; g++) lines.push(`  group g${g}(cloud)[Zone ${g}]`);
    for (let i = 0; i < total; i++)
      lines.push(`  service s${i}(server)[Service ${i}] in g${Math.floor(i / perGroup)}`);
    for (let i = 0; i < total; i++) {
      if (i % perGroup !== perGroup - 1) lines.push(`  s${i}:R --> L:s${i + 1}`);
      if (i % perGroup === 0 && i + perGroup < total)
        lines.push(`  s${i}:B --> T:s${i + perGroup}`);
    }

    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    await setEditorText(page, lines.join('\n') + '\n');
    await expect.poll(() => editorDoc(page)).toContain('service s499(server)[Service 499] in g24');
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
    await expect(page.locator('.problems')).toHaveCount(0);

    // A timer that keeps ticking unless the main thread is blocked.
    await page.evaluate(() => {
      const w = window as unknown as { __maxGap: number; __last: number };
      w.__maxGap = 0;
      w.__last = performance.now();
      setInterval(() => {
        const now = performance.now();
        w.__maxGap = Math.max(w.__maxGap, now - w.__last);
        w.__last = now;
      }, 25);
    });
    const started = Date.now();
    await page.getByRole('button', { name: 'Auto layout →' }).click();
    await expect
      .poll(() => editorDoc(page), { timeout: 15_000 })
      .toMatch(/%% @pos s499 -?\d+ -?\d+\n/);
    const elapsed = Date.now() - started;
    const maxGap = await page.evaluate(() => (window as unknown as { __maxGap: number }).__maxGap);
    console.log(
      `500 services: layout ${elapsed} ms, longest main-thread stall ${Math.round(maxGap)} ms`,
    );
    expect(elapsed).toBeLessThan(15_000);
    // Drawing the result takes a moment, but the layout itself must not block the page.
    expect(maxGap).toBeLessThan(5_000);
    expect(workers.some((u) => u.includes('layout.worker'))).toBe(true);

    // Only what is in view is drawn once the diagram is this big.
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
    expect(await page.locator('.react-flow__node').count()).toBeLessThan(total + groups);
  });
});

/** `groups` zones of `perGroup` services in a chain, each zone linked to the next. */
function zonesText(groups: number, perGroup: number) {
  const total = groups * perGroup;
  const lines = ['architecture-beta'];
  for (let g = 0; g < groups; g++) lines.push(`  group g${g}(cloud)[Zone ${g}]`);
  for (let i = 0; i < total; i++)
    lines.push(`  service s${i}(server)[Service ${i}] in g${Math.floor(i / perGroup)}`);
  for (let i = 0; i < total; i++) {
    if (i % perGroup !== perGroup - 1) lines.push(`  s${i}:R --> L:s${i + 1}`);
    if (i % perGroup === 0 && i + perGroup < total) lines.push(`  s${i}:B --> T:s${i + perGroup}`);
  }
  return lines.join('\n') + '\n';
}

test.describe('auto layout of a large diagram', () => {
  const layoutButton = (page: Page, arrow: '→' | '↓') =>
    page.getByRole('button', { name: `Auto layout ${arrow}` });
  const busy = (page: Page) => page.getByTestId('status-busy');

  /**
   * Holds the next message to the layout worker until `release`, so the checks below run while
   * the layout is certainly still busy, however fast or loaded the machine is.
   */
  /**
   * Holds every message posted to a worker until `release`. All of them are queued, not just the
   * last: the Problems lint worker also posts while the layout is held, and dropping the layout
   * request would leave the layout busy forever.
   */
  async function holdLayout(page: Page) {
    await page.evaluate(() => {
      const w = window as unknown as { __hold?: boolean; __held?: (() => void)[] };
      const post = Worker.prototype.postMessage;
      w.__hold = true;
      w.__held = [];
      Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
        const send = () => post.apply(this, args as Parameters<Worker['postMessage']>);
        if (w.__hold) w.__held!.push(send);
        else send();
      } as Worker['postMessage'];
    });
  }
  const release = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as { __hold?: boolean; __held?: (() => void)[] };
      w.__hold = false;
      for (const send of w.__held?.splice(0) ?? []) send();
    });

  async function openZones(page: Page) {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    await setEditorText(page, zonesText(20, 25));
    await expect.poll(() => editorDoc(page)).toContain('service s499(server)[Service 499] in g19');
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
  }

  test('shows a busy state, ignores a second request, then wraps the groups into rows', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await openZones(page);
    const right = layoutButton(page, '→');
    const down = layoutButton(page, '↓');
    await holdLayout(page);
    await right.click();
    // Both buttons wait, the one that runs with a spinner, and the status bar says why.
    await expect(right).toBeDisabled();
    await expect(down).toBeDisabled();
    await expect(right).toHaveAttribute('aria-busy', 'true');
    await expect(right.locator('.spinner-turning')).toBeVisible();
    await expect(busy(page)).toContainText('Laying out 500 nodes…');
    await expect(busy(page).locator('.spinner-turning')).toBeVisible();

    // A second request while it runs is ignored, not queued.
    await down.click({ force: true });
    await expect(busy(page)).toContainText('Laying out 500 nodes…');
    await expect(right).toHaveAttribute('aria-busy', 'true');
    // The context menu and the command palette offer the layouts disabled meanwhile.
    await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 5, y: 5 } });
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Auto layout ↓' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await menu.getByRole('menuitem', { name: 'Auto layout ↓' }).click({ force: true });
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+K');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill('auto layout');
    const option = palette.getByRole('option', { name: 'Auto layout ↓' });
    await expect(option).toHaveAttribute('aria-disabled', 'true');
    await option.click({ force: true });
    // A disabled command keeps the palette open.
    await expect(palette).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(right).toHaveAttribute('aria-busy', 'true');

    // Done: everything is back, with the Undo message for the layout.
    await release(page);
    await expect(busy(page)).toHaveCount(0, { timeout: 90_000 });
    await expect(right).toBeEnabled();
    await expect(down).toBeEnabled();
    await expect(notice(page)).toContainText('Auto layout applied');
    await expect(notice(page).getByRole('button', { name: 'Undo' })).toBeVisible();
    // The editor takes the new text a frame after the notice shows.
    await expect.poll(() => editorDoc(page)).toMatch(/%% @pos s499 -?\d+ -?\d+\n/);
    const laid = await editorDoc(page);
    // Nothing was queued behind it.
    await page.waitForTimeout(1500);
    await expect(busy(page)).toHaveCount(0);
    expect(await editorDoc(page)).toBe(laid);

    // The 20 zones wrap into rows instead of one long strip.
    const zones = [...laid.matchAll(/%% @pos g\d+ (-?\d+) (-?\d+) (\d+) (\d+)/g)].map((m) => ({
      x: +m[1]!,
      y: +m[2]!,
      w: +m[3]!,
      h: +m[4]!,
    }));
    expect(zones).toHaveLength(20);
    expect(new Set(zones.map((z) => z.y)).size).toBeGreaterThan(2);
    const width = Math.max(...zones.map((z) => z.x + z.w)) - Math.min(...zones.map((z) => z.x));
    const height = Math.max(...zones.map((z) => z.y + z.h)) - Math.min(...zones.map((z) => z.y));
    expect(width / height).toBeGreaterThan(0.5);
    expect(width / height).toBeLessThan(5);
  });

  test('keeps typing that happens while it runs, and drops the stale layout', async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openZones(page);
    await holdLayout(page);
    await layoutButton(page, '↓').click();
    await expect(busy(page)).toContainText('Laying out 500 nodes…');
    // With reduced motion the indicator stands still.
    await expect(busy(page).locator('.spinner-still')).toBeVisible();
    await expect(busy(page).locator('.spinner-turning')).toBeHidden();

    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText('service late(server)[Typed meanwhile]\n');
    await expect.poll(() => editorDoc(page)).toContain('[Typed meanwhile]');
    await release(page);
    await expect(busy(page)).toHaveCount(0, { timeout: 90_000 });
    await expect(notice(page)).toContainText('the diagram changed while it ran');
    const doc = await editorDoc(page);
    expect(doc).toContain('service late(server)[Typed meanwhile]');
    expect(doc).not.toContain('%% @pos s499');
    await expect(layoutButton(page, '↓')).toBeEnabled();
  });
});

test.describe('edge routes', () => {
  test('auto-layout stores routes, the canvas draws them, and moving a node drops its routes', async ({
    page,
  }) => {
    await page.goto('/');
    await expect.poll(() => editorDoc(page)).toMatch(/%% @route \w+ \w+ /);
    const doc = await editorDoc(page);
    const routes = [...doc.matchAll(/%% @route (\w+) (\w+) ((?:-?\d+,-?\d+ ?)+)/g)].map((m) => ({
      from: m[1]!,
      to: m[2]!,
      first: m[3]!.split(' ')[0]!.replace(',', ' '),
    }));
    expect(routes.length).toBeGreaterThan(0);

    // Routed edges use the custom edge, drawn through the stored bend points.
    const routed = page.locator('.react-flow__edge-routed');
    await expect(routed).toHaveCount(routes.length);
    const paths = await routed
      .locator('path.react-flow__edge-path')
      .evaluateAll((ps) => ps.map((p) => p.getAttribute('d') ?? ''));
    for (const r of routes) expect(paths.some((d) => d.includes(`L${r.first}`))).toBe(true);

    // Moving one end of a routed edge drops that edge's route, and only routes touching it.
    const moved = routes[0]!.from;
    const node = page.locator(`.react-flow__node[data-id="${moved}"]`);
    const box = (await node.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 34, { steps: 6 });
    await page.mouse.up();
    const stale = routes.filter((r) => r.from === moved || r.to === moved);
    for (const r of stale)
      await expect.poll(() => editorDoc(page)).not.toContain(`%% @route ${r.from} ${r.to} `);
    const after = await editorDoc(page);
    expect(after).toMatch(new RegExp(`%% @pos ${moved} `));
    for (const r of routes.filter((x) => !stale.includes(x)))
      expect(after).toContain(`%% @route ${r.from} ${r.to} `);
    await expect(routed).toHaveCount(routes.length - stale.length);
  });
});

test.describe('colors and legend', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
  });

  test('a swatch in the inspector writes %% @style and colors the group on the canvas', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await canvasNode(page, 'VPC').locator('.arch-group-title').click();
    await page.locator('.inspector').getByRole('button', { name: 'Teal' }).click();
    await expect.poll(() => editorDoc(page)).toContain('%% @style vpc fill=teal stroke=teal');
    const group = page.locator('.react-flow__node[data-id="vpc"] .arch-group');
    await expect(group).toHaveCSS('border-top-color', 'rgb(13, 148, 136)');
    await expect(page.locator('.inspector').getByRole('button', { name: 'Teal' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Several nodes at once.
    await selectNode(page, 'Web');
    await canvasNode(page, 'Orders DB').click({ modifiers: ['Shift'] });
    await expect(page.locator('.inspector h2')).toHaveText('2 selected');
    await page.locator('.inspector').getByRole('button', { name: 'Orange' }).click();
    await expect.poll(() => editorDoc(page)).toContain('%% @style web fill=orange stroke=orange');
    expect(await editorDoc(page)).toContain('%% @style db fill=orange stroke=orange');
    await expect(page.locator('.react-flow__node[data-id="web"] .arch-service')).toHaveCSS(
      'border-top-color',
      'rgb(234, 88, 12)',
    );

    // Reset removes the line.
    await canvasNode(page, 'VPC').locator('.arch-group-title').click();
    await page.locator('.inspector').getByRole('button', { name: 'Default color' }).click();
    await expect.poll(() => editorDoc(page)).not.toContain('%% @style vpc');
  });

  test('typed styles that are not allowed colors are ignored', async ({ page }) => {
    await page.goto('/');
    await setEditorText(
      page,
      SIMPLE + '  %% @style vpc fill=red;background:url(javascript:alert(1)) stroke=#ff0000\n',
    );
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    const group = page.locator('.react-flow__node[data-id="vpc"] .arch-group');
    await expect(group).toHaveCSS('border-top-color', 'rgb(255, 0, 0)');
    const style = (await group.getAttribute('style')) ?? '';
    expect(style).not.toContain('javascript');
  });

  test('SVG export adds a legend when asked', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE + '  %% @style vpc fill=purple stroke=purple\n');
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    const exportSvg = async () => {
      const download = page.waitForEvent('download');
      await menuAction(page, 'Export', 'Export SVG');
      const file = await download;
      const chunks: Buffer[] = [];
      for await (const chunk of await file.createReadStream()) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString('utf8');
    };
    const plain = await exportSvg();
    expect(plain).not.toContain('class="legend"');
    expect(plain).toContain('var(--pal-purple-stroke)');

    const legend = (await openMenu(page, 'Export')).getByRole('menuitemcheckbox', {
      name: 'Legend',
    });
    await expect(legend).not.toBeChecked();
    await legend.click();
    // Check boxes keep the menu open, so several can be toggled.
    await expect(legend).toBeChecked();
    const svg = await exportSvg();
    expect(svg).toContain('class="legend"');
    expect(svg).toContain('>Legend</text>');
    // Icons used once are listed by their node's label (VPC's cloud), the color by its group.
    expect(svg).toContain('>Orders DB</text>');
    expect(svg.split('>VPC</text>').length - 1).toBe(3);
  });
});

const KINKED = `architecture-beta
  service api(server)[API]
  service queue(lucide:list-ordered)[Queue]
  service worker(server)[Worker]
  api:B -[enqueue]-> L:queue
  queue:R --> L:worker
  %% @pos api 40 40
  %% @pos queue 320 200
  %% @pos worker 560 200
  %% @route api queue 88,248
`;

/** The y of every point of an edge's drawn path. */
const pathYs = (d: string) => [...d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => Number(m[2]));

test.describe('straight edges', () => {
  test('aligning two nodes re-picks the sides of the edge between them, so it is straight', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, KINKED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(page.locator('.react-flow__edge-routed')).toHaveCount(1);
    await selectNode(page, 'API');
    await canvasNode(page, 'Queue').click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: 'Align middle' }).click();
    await expect.poll(() => editorDoc(page)).toContain('api:R -[enqueue]-> L:queue');
    const doc = await editorDoc(page);
    expect(doc).not.toContain('@route api queue');
    // The other edge had no moved end and keeps its sides.
    expect(doc).toContain('queue:R --> L:worker');
    const d = await page
      .locator('.react-flow__edge')
      .filter({ hasText: 'enqueue' })
      .locator('path.react-flow__edge-path')
      .getAttribute('d');
    const ys = pathYs(d ?? '');
    expect(ys.length).toBeGreaterThan(1);
    expect(new Set(ys).size).toBe(1);
  });
});

test.describe('duplicate, copy and paste', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('Ctrl+D duplicates a node with a new id, offset, and selects the copy', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await selectNode(page, 'Alpha');
    await page.keyboard.press('ControlOrMeta+D');
    await expect.poll(() => editorDoc(page)).toContain('service a2(server)[Alpha]');
    expect(await editorDoc(page)).toContain('%% @pos a2 64 64');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'a2');
    // The inspector's button does the same.
    await page.locator('.inspector').getByRole('button', { name: 'Duplicate' }).click();
    await expect.poll(() => editorDoc(page)).toContain('service a3(server)[Alpha]');
    expect(await editorDoc(page)).toContain('%% @pos a3 88 88');
  });

  test('duplicating a group copies its children and the edges inside it', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await canvasNode(page, 'VPC').locator('.arch-group-title').click();
    await page.keyboard.press('ControlOrMeta+D');
    await expect.poll(() => editorDoc(page)).toContain('group vpc2(cloud)[VPC]');
    const doc = await editorDoc(page);
    expect(doc).toContain('service web2(server)[Web] in vpc2');
    expect(doc).toContain('service db2(database)[Orders DB] in vpc2');
    expect(doc).toContain('web2:R --> L:db2');
    await expect(page.locator('.react-flow__node')).toHaveCount(6);
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  });

  test('copy and paste through the system clipboard, at the pointer, as one undo step', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await selectNode(page, 'Alpha');
    await page.keyboard.press('ControlOrMeta+C');
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain('service a(server)[Alpha]');
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain('%% @pos a 0 0');

    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.move(pane.x + pane.width - 160, pane.y + pane.height - 160);
    await page.keyboard.press('ControlOrMeta+V');
    await expect.poll(() => editorDoc(page)).toContain('service a2(server)[Alpha]');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'a2');
    // Pasted where the pointer is (within a few pixels: positions are whole canvas units).
    const pasted = (await page.locator('.react-flow__node[data-id="a2"]').boundingBox())!;
    expect(Math.abs(pasted.x - (pane.x + pane.width - 160))).toBeLessThan(8);
    expect(Math.abs(pasted.y - (pane.y + pane.height - 160))).toBeLessThan(8);

    await page.keyboard.press('ControlOrMeta+Z');
    await expect.poll(() => editorDoc(page)).not.toContain('a2');
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });

  test('pasting into the code editor keeps the native behaviour', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await selectNode(page, 'Gamma');
    await page.keyboard.press('ControlOrMeta+C');
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain('service c(disk)[Gamma]');
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('ControlOrMeta+V');
    await expect.poll(() => editorDoc(page)).toContain('%% @pos c 0 0');
    // The text went into the editor, not onto the canvas as a new node.
    expect(await editorDoc(page)).not.toContain('c2');
  });

  test('cut removes the selection and paste brings it back', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await selectNode(page, 'Beta');
    await page.keyboard.press('ControlOrMeta+X');
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await expect.poll(() => editorDoc(page)).not.toContain('service b(');
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 120);
    await page.keyboard.press('ControlOrMeta+V');
    await expect.poll(() => editorDoc(page)).toContain('service b(database)[Beta]');
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });
});

test.describe('icon names', () => {
  test('curated icons have readable, translated names', async ({ page }) => {
    await page.goto('/');
    const palette = page.locator('.palette');
    await expect(palette.locator('.tile[title="Firewall"]')).toBeVisible();
    await expect(palette.locator('.tile[title="Load balancer"]')).toBeVisible();
    await expect(palette.locator('.tile[title="Shield"]')).toHaveCount(0);
    await palette.getByRole('searchbox').fill('firewall');
    await expect(palette.locator('.tile').first()).toHaveAttribute('title', 'Firewall');

    await page.getByRole('combobox', { name: 'Language' }).selectOption('he');
    await palette.getByRole('searchbox').fill('');
    await expect(palette.locator('.tile[title="חומת אש"]')).toBeVisible();
    // Searching in the UI language finds it too.
    await palette.getByRole('searchbox').fill('חומת אש');
    await expect(palette.locator('.tile').first()).toHaveAttribute('title', 'חומת אש');
  });

  test('on-prem storage icons are in the palette and found by their keywords', async ({ page }) => {
    await page.goto('/');
    const palette = page.locator('.palette');
    for (const title of ['Disk array', 'SAN', 'NAS', 'Tape library'])
      await expect(palette.locator(`.tile[title="${title}"]`)).toBeVisible();
    const search = palette.getByRole('searchbox');
    for (const [query, title] of [
      ['raid', 'Disk array'],
      ['fibre channel', 'SAN'],
      ['truenas', 'NAS'],
      ['lto', 'Tape library'],
    ] as const) {
      await search.fill(query);
      await expect(palette.locator('.tile').first()).toHaveAttribute('title', title);
    }
  });
});

test.describe('app bar, command palette and theme', () => {
  test('File and Export menus work from the keyboard', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    const file = page.getByRole('button', { name: 'File', exact: true });
    await file.focus();
    await page.keyboard.press('Enter');
    const fileMenu = page.getByRole('menu', { name: 'File' });
    await expect(fileMenu).toBeVisible();
    await expect(file).toHaveAttribute('aria-expanded', 'true');
    const items = fileMenu.getByRole('menuitem');
    await expect(items).toHaveText([
      'New',
      'New from template…',
      /Open…/,
      /Save/,
      /Save as…/,
      'Import infrastructure…',
    ]);
    await expect(items.nth(0)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(items.nth(5)).toBeFocused();
    // Wraps around, and Home goes back to the top.
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(0)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(items.nth(5)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(items.nth(0)).toBeFocused();
    // A letter jumps to the next item starting with it.
    await page.keyboard.press('s');
    await expect(items.nth(3)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(fileMenu).toBeHidden();
    await expect(file).toBeFocused();
    await expect(file).toHaveAttribute('aria-expanded', 'false');

    // Arrow Up opens on the last item; Space toggles a check box and keeps the menu open.
    const exportButton = page.getByRole('button', { name: 'Export', exact: true });
    await exportButton.focus();
    await page.keyboard.press('ArrowUp');
    const legend = page.getByRole('menuitemcheckbox', { name: 'Legend' });
    await expect(legend).toBeFocused();
    await expect(legend).not.toBeChecked();
    await page.keyboard.press(' ');
    await expect(legend).toBeChecked();
    // Enter on an item runs it and closes the menu.
    await page.keyboard.press('Home');
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    expect((await download).suggestedFilename()).toBe('untitled.svg');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(exportButton).toBeFocused();

    // A click outside closes an open menu.
    await exportButton.click();
    await expect(page.getByRole('menu', { name: 'Export' })).toBeVisible();
    await page.locator('.statusbar').click();
    await expect(page.getByRole('menu')).toHaveCount(0);
  });

  test('menus open toward the inside edge in right-to-left layouts', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('combobox', { name: 'Language' }).selectOption('he');
    const trigger = page.getByRole('button', { name: 'קובץ', exact: true });
    await trigger.click();
    const button = (await trigger.boundingBox())!;
    // Lined up with the trigger's right edge, so it opens leftwards, into the window. Polled,
    // because the short open animation can still be running when the menu first appears.
    await expect
      .poll(async () => {
        const menu = (await page.getByRole('menu', { name: 'קובץ' }).boundingBox())!;
        return Math.abs(menu.x + menu.width - (button.x + button.width));
      })
      .toBeLessThan(2);
    const menu = (await page.getByRole('menu', { name: 'קובץ' }).boundingBox())!;
    expect(menu.x).toBeGreaterThan(0);
  });

  test('Ctrl+K opens the command palette; "export svg" + Enter downloads the SVG', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    await page.locator('.statusbar').click();
    await page.keyboard.press('ControlOrMeta+K');
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole('combobox');
    await expect(input).toBeFocused();
    await input.fill('export svg');
    const first = dialog.getByRole('option').first();
    await expect(first).toHaveText('Export SVG');
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await expect(input).toHaveAttribute('aria-activedescendant', (await first.getAttribute('id'))!);
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    const file = await download;
    expect(file.suggestedFilename()).toBe('untitled.svg');
    await expect(dialog).toBeHidden();

    // Escape closes it without running anything.
    await page.keyboard.press('ControlOrMeta+K');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('the command palette is fuzzy and adds palette icons to the canvas', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await page.locator('.statusbar').click();
    await page.keyboard.press('ControlOrMeta+K');
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    const input = dialog.getByRole('combobox');
    // Letters in order match too ("fwl" finds Firewall).
    await input.fill('add fwl');
    await expect(dialog.getByRole('option').first()).toHaveText('Add Firewall');
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await expect(page.locator('.cm-content')).toContainText('service firewall(lucide:brick-wall)');
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'firewall');

    // Arrow keys move the active option.
    await page.keyboard.press('ControlOrMeta+K');
    await input.fill('auto layout');
    const options = dialog.getByRole('option');
    await expect(options).toHaveCount(2);
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await input.fill('zzzzqqq');
    await expect(dialog).toContainText('No matching commands');
  });

  test('the theme choice switches to dark mode and survives a reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    const html = page.locator('html');
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const light = await background();
    await expect(html).not.toHaveAttribute('data-theme');

    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    const dark = await background();
    expect(dark).not.toBe(light);
    // The body really is dark: low lightness in OKLCH.
    expect(Number(/oklch\(([\d.]+)/.exec(dark)?.[1] ?? 1)).toBeLessThan(0.3);
    await expect(page.locator('.react-flow')).toHaveClass(/dark/);

    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    expect(await background()).toBe(dark);
    await page.getByRole('button', { name: 'Theme' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toBeChecked();

    // "System" follows the operating system again.
    await page.getByRole('menuitemradio', { name: 'System' }).click();
    await expect(html).not.toHaveAttribute('data-theme');
    expect(await background()).toBe(light);
    await page.emulateMedia({ colorScheme: 'dark' });
    expect(await background()).toBe(dark);
  });

  test('keyboard focus shows a visible focus ring, mouse clicks do not', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    const file = page.getByRole('button', { name: 'File', exact: true });
    const ring = () =>
      file.evaluate((el) => {
        const s = getComputedStyle(el);
        return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor };
      });

    // Open and close the menu with the mouse: the button gets focus back, without a ring.
    await file.click();
    await expect(page.getByRole('menu', { name: 'File' })).toBeVisible();
    await file.click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(file).toBeFocused();
    expect((await ring()).style).toBe('none');

    // Tabbing to it from the brand (the element before it) shows the ring.
    await page.locator('.brand').click();
    await page.keyboard.press('Tab');
    await expect(file).toBeFocused();
    const focused = await ring();
    expect(focused.style).toBe('solid');
    expect(focused.width).toBe('2px');
  });
});

test.describe('resizable panels', () => {
  // A wide window, where the editor starts beside the canvas (D6); mid-sized windows start with
  // it above the canvas, which 'default layout by window width' covers.
  test.use({ viewport: { width: 1600, height: 900 } });
  const pane = (page: Page, id: 'palette' | 'editor' | 'inspector') => page.locator(`#pane-${id}`);
  const splitter = (page: Page, name: string) => page.getByRole('separator', { name, exact: true });
  const widthOf = async (page: Page, id: 'palette' | 'editor' | 'inspector') =>
    (await pane(page, id).boundingBox())!.width;

  /** Drags a splitter by dx/dy pixels with the mouse, in small steps like a person would. */
  async function drag(page: Page, name: string, dx: number, dy = 0) {
    const box = (await splitter(page, name).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + Math.min(box.height / 2, 200);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
  }

  /** View → Code editor beside / above the canvas. */
  const editorPosition = async (page: Page, where: 'beside' | 'above') =>
    (await openMenu(page, 'View'))
      .getByRole('menuitemradio', { name: `Code editor ${where} the canvas` })
      .click();

  /** True when every node of the diagram is drawn inside the canvas. */
  const allNodesInCanvas = (page: Page) =>
    page.evaluate(() => {
      const pane = document.querySelector('.react-flow')!.getBoundingClientRect();
      return [...document.querySelectorAll('.react-flow__node')].every((el) => {
        const b = el.getBoundingClientRect();
        return (
          b.left >= pane.left - 1 &&
          b.top >= pane.top - 1 &&
          b.right <= pane.right + 1 &&
          b.bottom <= pane.bottom + 1
        );
      });
    });

  /** The sample's outer group has its top-left corner inside the canvas. */
  const cloudTopLeftInCanvas = async (page: Page) => {
    const pane = (await page.locator('.react-flow').boundingBox())!;
    const cloud = (await canvasNode(page, 'Cloud').first().boundingBox())!;
    return (
      cloud.x >= pane.x - 1 &&
      cloud.y >= pane.y - 1 &&
      cloud.x < pane.x + pane.width &&
      cloud.y < pane.y + pane.height
    );
  };

  test('dragging the palette and editor splitters resizes them, and the sizes survive a reload', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    const palette = await widthOf(page, 'palette');
    const editor = await widthOf(page, 'editor');
    expect(palette).toBeCloseTo(224, 0);

    await drag(page, 'Resize palette', 80);
    await expect.poll(() => widthOf(page, 'palette')).toBeCloseTo(palette + 80, 0);
    await expect(splitter(page, 'Resize palette')).toHaveAttribute('aria-valuenow', '304');

    await drag(page, 'Resize code editor', -100);
    await expect.poll(() => widthOf(page, 'editor')).toBeCloseTo(editor - 100, 0);

    await page.reload();
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    expect(await widthOf(page, 'palette')).toBeCloseTo(palette + 80, 0);
    expect(await widthOf(page, 'editor')).toBeCloseTo(editor - 100, 0);

    // A panel stops at its limits: the palette is 160-360px wide.
    await drag(page, 'Resize palette', 400);
    await expect.poll(() => widthOf(page, 'palette')).toBeCloseTo(360, 0);
    // Dragging well past the minimum collapses it to a rail.
    await drag(page, 'Resize palette', -320);
    await expect(pane(page, 'palette')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Show palette' })).toBeVisible();
  });

  test('a focused splitter resizes with the arrow keys, Shift, Home and End', async ({ page }) => {
    await page.goto('/');
    const handle = splitter(page, 'Resize palette');
    await expect(handle).toHaveAttribute('aria-orientation', 'vertical');
    await expect(handle).toHaveAttribute('aria-controls', 'pane-palette');
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuenow', '240');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuenow', '304');
    await page.keyboard.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuenow', '288');
    expect(await widthOf(page, 'palette')).toBeCloseTo(288, 0);
    await page.keyboard.press('Home');
    await expect(handle).toHaveAttribute('aria-valuenow', '160');
    await page.keyboard.press('End');
    await expect(handle).toHaveAttribute('aria-valuenow', '360');

    // The inspector is on the other side: moving its splitter left (toward the canvas) widens it.
    const inspector = splitter(page, 'Resize properties');
    await inspector.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(inspector).toHaveAttribute('aria-valuenow', '272');
    await expect.poll(() => widthOf(page, 'inspector')).toBeCloseTo(272, 0);
  });

  test('panels collapse and come back from the toggle buttons, rails, double-click, Enter and shortcuts', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    const toggle = page.getByRole('button', { name: 'Palette', exact: true });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(pane(page, 'palette')).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    // The collapsed palette leaves a rail that brings it back at the same width.
    const rail = page.getByRole('button', { name: 'Show palette' });
    expect((await rail.boundingBox())!.width).toBeCloseTo(32, 0);
    await rail.click();
    await expect(pane(page, 'palette')).toBeVisible();
    expect(await widthOf(page, 'palette')).toBeCloseTo(224, 0);

    // Double-click a splitter to collapse its panel, and again to restore it.
    await splitter(page, 'Resize properties').dblclick();
    await expect(pane(page, 'inspector')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Show properties' })).toBeVisible();
    await splitter(page, 'Resize properties').dblclick();
    await expect(pane(page, 'inspector')).toBeVisible();

    // Enter on a focused splitter does the same.
    await splitter(page, 'Resize code editor').focus();
    await page.keyboard.press('Enter');
    await expect(pane(page, 'editor')).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(pane(page, 'editor')).toBeVisible();

    // Keyboard shortcuts, also while typing in the code editor.
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(pane(page, 'editor')).toBeHidden();
    // Focus does not get lost on <body> when its panel goes away.
    await expect(page.locator('.canvas')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(pane(page, 'editor')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+b');
    await expect(pane(page, 'palette')).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Period');
    await expect(pane(page, 'inspector')).toBeHidden();

    // Collapsed panels stay collapsed after a reload.
    await page.reload();
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await expect(pane(page, 'palette')).toBeHidden();
    await expect(pane(page, 'inspector')).toBeHidden();
    await expect(pane(page, 'editor')).toBeVisible();

    // The View menu shows and toggles them too.
    const view = await openMenu(page, 'View');
    const item = view.getByRole('menuitemcheckbox', { name: 'Properties' });
    await expect(item).toHaveAttribute('aria-checked', 'false');
    await item.click();
    await expect(pane(page, 'inspector')).toBeVisible();
    await expect(item).toHaveAttribute('aria-checked', 'true');
  });

  test('the command palette toggles panels and focus mode', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('ControlOrMeta+K');
    await page.getByRole('combobox', { name: 'Command palette' }).fill('toggle code');
    await expect(
      page.getByRole('listbox', { name: 'Command palette' }).getByRole('option').first(),
    ).toContainText('Toggle code editor');
    await page.keyboard.press('Enter');
    await expect(pane(page, 'editor')).toBeHidden();

    await page.keyboard.press('ControlOrMeta+K');
    await page.getByRole('combobox', { name: 'Command palette' }).fill('focus canvas');
    await page.keyboard.press('Enter');
    await expect(pane(page, 'palette')).toBeHidden();
    await expect(pane(page, 'inspector')).toBeHidden();
  });

  test('the editor can sit above the canvas, with a row splitter between them', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await editorPosition(page, 'above');
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'above');

    const editor = (await pane(page, 'editor').boundingBox())!;
    const stage = (await page.locator('.stage').boundingBox())!;
    // A vertical split: same column, editor on top.
    expect(editor.y + editor.height).toBeLessThanOrEqual(stage.y + 1);
    expect(editor.x).toBeCloseTo(stage.x, 0);
    expect(editor.width).toBeCloseTo(stage.width, 0);
    expect(editor.height).toBeCloseTo(240, 0);

    const row = splitter(page, 'Resize code editor');
    await expect(row).toHaveAttribute('aria-orientation', 'horizontal');
    await drag(page, 'Resize code editor', 0, 80);
    await expect
      .poll(async () => (await pane(page, 'editor').boundingBox())!.height)
      .toBeCloseTo(320, 0);
    await row.focus();
    await page.keyboard.press('ArrowUp');
    await expect(row).toHaveAttribute('aria-valuenow', '304');

    await page.reload();
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'above');
    expect((await pane(page, 'editor').boundingBox())!.height).toBeCloseTo(304, 0);

    // Collapsed above the canvas, the editor leaves a horizontal rail.
    await splitter(page, 'Resize code editor').dblclick();
    const rail = (await page.getByRole('button', { name: 'Show code editor' }).boundingBox())!;
    expect(rail.height).toBeCloseTo(32, 0);
    expect(rail.width).toBeGreaterThan(300);

    await editorPosition(page, 'beside');
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'beside');
  });

  test('focus mode hides every side panel and Esc brings them back', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    const before = (await page.locator('.react-flow').boundingBox())!;
    await page.keyboard.press('ControlOrMeta+Shift+F');
    for (const id of ['palette', 'editor', 'inspector'] as const)
      await expect(pane(page, id)).toBeHidden();
    await expect(page.locator('.pane-rail')).toHaveCount(0);
    await expect(page.getByRole('separator')).toHaveCount(0);
    await expect(page.getByRole('status')).toContainText('Esc');
    const focusButton = page.getByRole('button', { name: 'Focus canvas' });
    await expect(focusButton).toHaveAttribute('aria-pressed', 'true');
    // The canvas gets the whole width.
    await expect
      .poll(async () => (await page.locator('.react-flow').boundingBox())!.width)
      .toBeGreaterThan(before.width + 500);
    await expect.poll(() => allNodesInCanvas(page)).toBe(true);

    // It survives a reload, and Esc leaves it.
    await page.reload();
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await expect(pane(page, 'palette')).toBeHidden();
    await page.keyboard.press('Escape');
    for (const id of ['palette', 'editor', 'inspector'] as const)
      await expect(pane(page, id)).toBeVisible();
    await expect(page.getByRole('status')).not.toContainText('Esc');

    // The stage bar button toggles it too.
    await focusButton.click();
    await expect(pane(page, 'editor')).toBeHidden();
    await focusButton.click();
    await expect(pane(page, 'editor')).toBeVisible();
  });

  test('Reset layout restores the default sizes and panels', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await drag(page, 'Resize palette', 60);
    await drag(page, 'Resize code editor', 90);
    await page.getByRole('button', { name: 'Properties', exact: true }).click();
    await editorPosition(page, 'above');
    await expect(pane(page, 'inspector')).toBeHidden();

    await menuAction(page, 'View', 'Reset layout');
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'beside');
    await expect(pane(page, 'inspector')).toBeVisible();
    expect(await widthOf(page, 'palette')).toBeCloseTo(224, 0);
    expect(await widthOf(page, 'editor')).toBeCloseTo(360, 0);
    expect(await widthOf(page, 'inspector')).toBeCloseTo(256, 0);
    await page.reload();
    expect(await widthOf(page, 'palette')).toBeCloseTo(224, 0);
  });

  test('in right-to-left layouts the panels mirror and dragging toward the canvas enlarges them', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('combobox', { name: 'Language' }).selectOption('he');
    await expect(page.locator('.app')).toHaveAttribute('dir', 'rtl');
    const palette = (await pane(page, 'palette').boundingBox())!;
    const editor = (await pane(page, 'editor').boundingBox())!;
    const inspector = (await pane(page, 'inspector').boundingBox())!;
    expect(palette.x).toBeGreaterThan(editor.x);
    expect(editor.x).toBeGreaterThan(inspector.x);

    // The palette is on the right, so dragging its splitter left (inward) widens it.
    await drag(page, 'שינוי גודל לוח הרכיבים', -80);
    await expect.poll(() => widthOf(page, 'palette')).toBeCloseTo(304, 0);
    const box = (await pane(page, 'palette').boundingBox())!;
    expect(box.x + box.width).toBeCloseTo(palette.x + palette.width, 0);
    // Arrow keys follow the screen: ← moves the splitter left, which widens the palette here.
    const handle = splitter(page, 'שינוי גודל לוח הרכיבים');
    await handle.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuenow', '320');
    await page.keyboard.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuenow', '304');
    // The inspector is on the left: dragging its splitter right widens it.
    await drag(page, 'שינוי גודל המאפיינים', 40);
    await expect.poll(() => widthOf(page, 'inspector')).toBeCloseTo(296, 0);
  });

  test('the canvas re-fits after its panes are resized, never below 75%', async ({ page }) => {
    // The desktop app's default window size, with the editor moved beside the canvas.
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await editorPosition(page, 'beside');
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'beside');
    await expect.poll(() => cloudTopLeftInCanvas(page)).toBe(true);
    const before = (await page.locator('.react-flow').boundingBox())!.width;

    // A wider editor squeezes the canvas and the view re-fits. The sample no longer fits at 75%,
    // so the view stays at 75% and keeps the top-left group in view (D7).
    await drag(page, 'Resize code editor', 120);
    await expect
      .poll(async () => (await page.locator('.react-flow').boundingBox())!.width)
      .toBeCloseTo(before - 120, 0);
    // When the top-left group is wider than the canvas at 75%, its left edge is pinned and the
    // view may not move; otherwise it moves with the canvas.
    await holdsStill(page.locator('.react-flow__node').first());
    await expect.poll(() => cloudTopLeftInCanvas(page)).toBe(true);
    expect(await canvasZoom(page)).toBeGreaterThanOrEqual(0.749);

    // The canvas never gets narrower than 280px, however far a splitter is dragged.
    await drag(page, 'Resize code editor', 600);
    expect((await page.locator('.react-flow').boundingBox())!.width).toBeGreaterThanOrEqual(279);
    await expect.poll(() => cloudTopLeftInCanvas(page)).toBe(true);
    expect(await canvasZoom(page)).toBeGreaterThanOrEqual(0.749);

    await page.getByRole('button', { name: 'Palette', exact: true }).click();
    await page.getByRole('button', { name: 'Properties', exact: true }).click();
    await expect.poll(() => cloudTopLeftInCanvas(page)).toBe(true);
  });

  test('narrow windows start with the properties panel as a rail', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await expect(pane(page, 'inspector')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Show properties' })).toBeVisible();
    expect((await page.locator('.react-flow').boundingBox())!.width).toBeGreaterThanOrEqual(280);
    // Opening it squeezes the editor rather than the canvas.
    await page.getByRole('button', { name: 'Show properties' }).click();
    await expect(pane(page, 'inspector')).toBeVisible();
    expect((await page.locator('.react-flow').boundingBox())!.width).toBeGreaterThanOrEqual(279);
    // No horizontal scrolling.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1000,
    );
  });
});

test.describe('drafts', () => {
  test('unsaved work survives a reload and can be recovered', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    // The draft is written shortly after typing stops, and the status bar says so.
    const statusbar = page.locator('.statusbar');
    await expect(statusbar).toContainText('Unsaved - draft kept in browser');

    // The tab goes away (crash, accidental reload) and comes back showing the sample...
    await page.reload();
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    const banner = page.locator('.banner', { hasText: 'Recover unsaved draft' });
    await expect(banner).toContainText(/from \d{1,2}:\d{2}/);
    // ...and offers the draft back, still unsaved.
    await banner.getByRole('button', { name: 'Recover' }).click();
    await expect(banner).toBeHidden();
    await expect(page.locator('.cm-content')).toContainText('service db(database)[Orders DB]');
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(page).toHaveTitle(/^• /);
    await expect(statusbar).toContainText('Unsaved - draft kept in browser');
  });

  test('Discard forgets the draft', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.statusbar')).toContainText('draft kept in browser');

    await page.reload();
    const banner = page.locator('.banner', { hasText: 'Recover unsaved draft' });
    await expect(banner).toBeVisible();
    await banner.getByRole('button', { name: 'Discard' }).click();
    await expect(banner).toBeHidden();
    await expect(canvasNode(page, 'Load balancer')).toBeVisible();
    await expect(page.locator('.statusbar')).not.toContainText('Unsaved');
    // Gone from storage, not just from the screen.
    await expect.poll(() => readDraft(page, 'untitled')).toBeUndefined();

    // Nothing left to offer next time: by the time the sample has been laid out (longer than
    // reading the store takes) no banner has appeared.
    await page.reload();
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    await expect(page.locator('.banner')).toHaveCount(0);
  });

  test('opening a file withdraws the offer; the layout a file gets is not kept as a draft', async ({
    page,
  }) => {
    // The <input type=file> path, so Playwright can choose the file.
    await page.addInitScript(() => {
      delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    });
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.statusbar')).toContainText('draft kept in browser');
    await page.reload();
    const banner = page.locator('.banner', { hasText: 'Recover unsaved draft' });
    await expect(banner).toBeVisible();

    // Opening a file replaces the document, so the offer goes; the untitled draft itself stays.
    const chooser = page.waitForEvent('filechooser');
    await menuAction(page, 'File', 'Open…');
    await (
      await chooser
    ).setFiles({ name: 'plain.mmd', mimeType: 'text/plain', buffer: Buffer.from(SIMPLE) });
    await expect(page.locator('.file-name')).toContainText('plain.mmd');
    await expect(banner).toBeHidden();
    await expect(page.locator('.cm-content')).toContainText('%% @pos web');
    // The layout makes the document unsaved (saving writes the positions), but none of it is the
    // user's work, so no draft is written for it...
    await expect(page).toHaveTitle(/^• plain\.mmd/);
    await expect(page.locator('.statusbar')).toContainText('Unsaved');
    await page.waitForTimeout(800);
    await expect(page.locator('.statusbar')).not.toContainText('draft kept');
    expect(await readDraft(page, 'plain.mmd')).toBeUndefined();
    expect(await readDraft(page, 'untitled')).toMatchObject({ key: 'untitled' });

    // ...until the user changes something.
    await setEditorText(page, SIMPLE.replace('[Web]', '[Web app]'));
    await expect(page.locator('.statusbar')).toContainText('draft kept in browser');
    expect(await readDraft(page, 'plain.mmd')).toMatchObject({
      key: 'plain.mmd',
      fileName: 'plain.mmd',
      text: expect.stringContaining('[Web app]'),
    });
  });
});

test('wheel pans by default, zooms by preference and supports pinch in both modes', async ({
  page,
}) => {
  await page.goto('/');
  const pane = page.locator('.react-flow__pane');
  const viewport = page.locator('.react-flow__viewport');
  const transform = () =>
    viewport.evaluate((el) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      return { y: matrix.f, scale: matrix.a };
    });
  async function wheel(ctrlKey = false) {
    await pane.dispatchEvent('wheel', {
      deltaY: -24,
      ctrlKey,
      bubbles: true,
      cancelable: true,
      clientX: 640,
      clientY: 360,
    });
  }
  async function checkZoom(ctrlKey: boolean) {
    const before = await transform();
    await wheel(ctrlKey);
    await expect.poll(async () => (await transform()).scale).toBeGreaterThan(before.scale);
  }
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await pane.click({ position: { x: 5, y: 5 } });
  const before = await transform();
  await wheel();
  await expect.poll(async () => (await transform()).y).toBeGreaterThan(before.y);
  expect((await transform()).scale).toBe(before.scale);
  await checkZoom(true);
  const menu = await openMenu(page, 'View');
  await expect(menu.getByRole('menuitemradio', { name: 'Wheel: Pan' })).toBeChecked();
  await menu.getByRole('menuitemradio', { name: 'Wheel: Zoom' }).click();
  await page.reload();
  const restored = await openMenu(page, 'View');
  await expect(restored.getByRole('menuitemradio', { name: 'Wheel: Zoom' })).toBeChecked();
  await page.keyboard.press('Escape');
  await pane.click({ position: { x: 5, y: 5 } });
  await checkZoom(false);
  await checkZoom(true);
});

test.describe('switching between canvas and preview', () => {
  test('keeps the canvas and the selection after a round trip through the preview', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await selectNode(page, 'Web');
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    await expect(page.getByTestId('preview-svg').locator('> svg')).toBeVisible();
    await page.getByRole('tab', { name: 'Canvas' }).click();
    await expect(canvasNode(page, 'Web')).toBeVisible();
    await expect(canvasNode(page, 'Web')).toHaveClass(/selected/);
    await expect(page.locator('.cm-content')).toBeVisible();
    await expect(
      page.locator('.inspector label', { hasText: 'Label' }).locator('input'),
    ).toHaveValue('Web');
    expect(errors).toEqual([]);
  });

  test('keys pressed while the preview is shown do not reach the hidden canvas', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await selectNode(page, 'Web');
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    await expect(page.getByTestId('preview-svg').locator('> svg')).toBeVisible();
    await page.keyboard.press('Delete');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Delete');
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Canvas' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(canvasNode(page, 'Web')).toHaveClass(/selected/);
  });
});

test.describe('canvas error boundary', () => {
  test('a crash in the canvas keeps the editor working and the canvas can be reloaded', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await page.evaluate(
      () => ((window as { opsdrawCrashCanvas?: boolean }).opsdrawCrashCanvas = true),
    );
    await page.keyboard.insertText('  service cache(disk)[Cache]\n');
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Something went wrong drawing the diagram.');
    await expect(page.locator('.react-flow')).toHaveCount(0);
    // The rest of the app is still there and the editor still takes typing.
    await expect(page.locator('.cm-content')).toBeVisible();
    await page.keyboard.insertText('  service queue(server)[Queue]\n');
    await expect(page.locator('.cm-content')).toContainText('[Queue]');
    await page.evaluate(
      () => ((window as { opsdrawCrashCanvas?: boolean }).opsdrawCrashCanvas = false),
    );
    await alert.getByRole('button', { name: 'Reload the canvas' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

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

const canvasEdge = (page: Page, index: number) => page.getByTestId(`rf__edge-e${index}`);

/** Screen point at `at` (0..1) along an edge's line, moved `dy` pixels down. */
async function edgePoint(page: Page, index: number, at = 0.25, dy = 0) {
  return canvasEdge(page, index)
    .locator('path.react-flow__edge-path')
    .evaluate(
      (path: SVGPathElement, [at, dy]) => {
        const p = path.getPointAtLength(path.getTotalLength() * at);
        const m = path.getScreenCTM()!;
        return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f + dy };
      },
      [at, dy] as const,
    );
}

/** Clicks the middle of a connection's label, where a person would. */
async function clickEdgeLabel(page: Page, text: string) {
  const box = (await page
    .locator('.react-flow__edge-textwrapper', { hasText: text })
    .boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

const inspectorHeading = (page: Page) => page.locator('.inspector h2').first();

test.describe('selecting connections', () => {
  // The fixture's nodes are placed for the wide layout, with the editor beside the canvas.
  test.use({ viewport: { width: 1600, height: 900 } });
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, EDGES);
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
    await canvasSettled(page);
  });

  test('a click on the line, or just beside it, selects the connection', async ({ page }) => {
    // 3px beside the line is still within its 12px hit area.
    const p = await edgePoint(page, 0, 0.25, 3);
    await page.mouse.click(p.x, p.y);
    await expect(canvasEdge(page, 0)).toHaveClass(/selected/);
    await expect(inspectorHeading(page)).toHaveText('Connection');

    const q = await edgePoint(page, 1, 0.5);
    await page.mouse.click(q.x, q.y);
    await expect(canvasEdge(page, 1)).toHaveClass(/selected/);
    await expect(canvasEdge(page, 0)).not.toHaveClass(/selected/);
  });

  test('a click on the label selects the connection, and Delete removes it', async ({ page }) => {
    await clickEdgeLabel(page, 'reads');
    await expect(canvasEdge(page, 0)).toHaveClass(/selected/);
    await expect(inspectorHeading(page)).toHaveText('Connection');
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(page.locator('.cm-content')).not.toContainText('a:R -[reads]-> L:b');
  });

  test('hovering a connection highlights it', async ({ page }) => {
    const path = canvasEdge(page, 1).locator('path.react-flow__edge-path');
    const stroke = () => path.evaluate((el) => getComputedStyle(el).stroke);
    const before = await stroke();
    const p = await edgePoint(page, 1, 0.5);
    await page.mouse.move(p.x, p.y);
    await expect.poll(stroke).not.toBe(before);
    await page.mouse.move(p.x + 150, p.y);
    await expect.poll(stroke).toBe(before);
  });

  test('the selection does not stick: a node or the empty canvas replaces it', async ({ page }) => {
    await clickEdgeLabel(page, 'reads');
    await expect(inspectorHeading(page)).toHaveText('Connection');
    await selectNode(page, 'Gamma');
    await expect(canvasEdge(page, 0)).not.toHaveClass(/selected/);
    await expect(
      page.locator('.inspector label', { hasText: 'Label' }).locator('input'),
    ).toHaveValue('Gamma');

    await clickEdgeLabel(page, 'reads');
    await expect(inspectorHeading(page)).toHaveText('Connection');
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + 20, pane.y + 20);
    await expect(canvasEdge(page, 0)).not.toHaveClass(/selected/);
    await expect(page.locator('.inspector')).toContainText('Select a node or a connection');
  });

  test('nodes win when a marquee picks up nodes and their connection', async ({ page }) => {
    const a = (await canvasNode(page, 'Alpha').boundingBox())!;
    const b = (await canvasNode(page, 'Beta').boundingBox())!;
    await page.keyboard.down('Shift');
    await page.mouse.move(a.x - 20, a.y - 20);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width + 20, b.y + b.height + 20, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(2);
    await expect(page.locator('.inspector')).toContainText('2 selected');
  });
});

test.describe('clicking nodes', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await canvasSettled(page);
  });

  test('a plain click on a node of a multi-selection selects only that node', async ({ page }) => {
    await selectAllThree(page);
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(3);
    await canvasNode(page, 'Beta').click();
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
    await expect(canvasNode(page, 'Beta')).toHaveClass(/selected/);
  });

  test('Shift, Ctrl or Meta plus click toggles a node', async ({ page }) => {
    await selectNode(page, 'Alpha');
    // On macOS, Control+click is a right-click.
    await canvasNode(page, 'Beta').click({
      modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'],
    });
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(2);
    await canvasNode(page, 'Alpha').click({ modifiers: ['Shift'] });
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
    await expect(canvasNode(page, 'Beta')).toHaveClass(/selected/);
    await canvasNode(page, 'Gamma').click({ modifiers: ['Meta'] });
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(2);
  });

  test('Shift-drag draws a marquee, and a plain click inside it selects one node', async ({
    page,
  }) => {
    const pane = (await page.locator('.react-flow').boundingBox())!;
    const nodes = await page
      .locator('.react-flow__node')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    const left = Math.max(pane.x + 2, Math.min(...nodes.map((b) => b.left)) - 20);
    const top = Math.max(pane.y + 2, Math.min(...nodes.map((b) => b.top)) - 20);
    const right = Math.max(...nodes.map((b) => b.right)) + 20;
    const bottom = Math.max(...nodes.map((b) => b.bottom)) + 20;
    await page.keyboard.down('Shift');
    await page.mouse.move(left, top);
    await page.mouse.down();
    await page.mouse.move(right, bottom, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(3);
    await canvasNode(page, 'Gamma').click();
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
    await expect(canvasNode(page, 'Gamma')).toHaveClass(/selected/);
  });

  test('dragging one node of a multi-selection moves them all and keeps the selection', async ({
    page,
  }) => {
    await selectAllThree(page);
    const from = (await canvasNode(page, 'Alpha').boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 40, from.y + 50, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(3);
    await expect(page.locator('.cm-content')).not.toContainText('%% @pos c 120 320');
  });
});

/** The canvas zoom, read from the viewport's transform. */
const CONNECT = `architecture-beta
  group vpc(cloud)[VPC]
  service web(server)[Web] in vpc
  service db(database)[Orders DB] in vpc
  service cache(disk)[Cache]
  web:R --> L:db
  %% @pos vpc 0 0 480 240
  %% @pos web 40 60
  %% @pos db 320 60
  %% @pos cache 680 60
`;

/** Gives the canvas keyboard focus with a click on its empty top-left corner. */
async function focusCanvas(page: Page) {
  await page.locator('.react-flow__pane').click({ position: { x: 8, y: 8 } });
}

const liveRegion = (page: Page) => page.locator('.canvas [aria-live="polite"]');
const labelField = (page: Page) => page.locator('.inspector').getByLabel('Label');

test.describe('keyboard-operable canvas', () => {
  // The fixtures' nodes are placed for the wide layout, with the editor beside the canvas.
  test.use({ viewport: { width: 1600, height: 900 } });

  test.describe('with three services', () => {
    test.beforeEach(async ({ page }) => {
      await page.goto('/');
      await setEditorText(page, EDGES);
      await expect(page.locator('.react-flow__edge')).toHaveCount(2);
      await canvasSettled(page);
    });

    test('Tab walks the nodes in reading order, then the connections', async ({ page }) => {
      await focusCanvas(page);
      await page.keyboard.press('Tab');
      await expect(canvasNode(page, 'Alpha')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(canvasNode(page, 'Beta')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(canvasNode(page, 'Gamma')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(canvasEdge(page, 0)).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(canvasEdge(page, 1)).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(canvasEdge(page, 0)).toBeFocused();
      // Focus alone selects nothing.
      await expect(
        page.locator('.react-flow__node.selected, .react-flow__edge.selected'),
      ).toHaveCount(0);
      // Past the last connection, Tab leaves the canvas for its controls.
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(page.locator('.react-flow__controls-zoomin')).toBeFocused();
    });

    test('Enter selects the focused node, Enter again edits its label, Escape clears', async ({
      page,
    }) => {
      await focusCanvas(page);
      await page.keyboard.press('Tab');
      const alpha = canvasNode(page, 'Alpha');
      await expect(alpha).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(alpha).toHaveClass(/selected/);
      await expect(labelField(page)).toHaveValue('Alpha');
      await expect(liveRegion(page)).toHaveText('Selected Alpha');

      await page.keyboard.press('Enter');
      // While it is edited, the label is the field's value, not the node's text.
      await expect(page.getByTestId('rf__node-a').locator('input')).toBeFocused();
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type('Front');
      await page.keyboard.press('Enter');
      await expect.poll(() => editorDoc(page)).toContain('service a(server)[Front]');
      // The keyboard is back on the node, which can be edited again with Enter.
      await expect(canvasNode(page, 'Front')).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
      await expect(page.locator('.inspector')).toContainText('Select a node or a connection');
      await expect(liveRegion(page)).toHaveText('Selection cleared');

      // Space selects too, and works on connections.
      await page.keyboard.press('Space');
      await expect(canvasNode(page, 'Front')).toHaveClass(/selected/);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(canvasEdge(page, 0)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(canvasEdge(page, 0)).toHaveClass(/selected/);
      await expect(inspectorHeading(page)).toHaveText('Connection');
    });

    test('arrow keys move a node selected from the keyboard, one @pos write and undo step per burst', async ({
      page,
    }) => {
      await focusCanvas(page);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      await expect(canvasNode(page, 'Alpha')).toHaveClass(/selected/);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowDown');
      // React Flow's own arrow handling is off: 2 × 8 across and 8 down, no more.
      await expect.poll(() => editorDoc(page)).toContain('%% @pos a 56 48');
      await page.keyboard.press('ControlOrMeta+Z');
      await expect.poll(() => editorDoc(page)).toContain('%% @pos a 40 40');

      // On a focused node that isn't selected, the arrows move nothing.
      await page.keyboard.press('Tab');
      await expect(canvasNode(page, 'Beta')).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(600);
      const doc = await editorDoc(page);
      expect(doc).toContain('%% @pos a 40 40');
      expect(doc).toContain('%% @pos b 400 40');
    });

    test('Alt+arrow goes to the nearest node that way', async ({ page }) => {
      const url = page.url();
      await focusCanvas(page);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Alt+ArrowRight');
      await expect(canvasNode(page, 'Beta')).toBeFocused();
      await page.keyboard.press('Alt+ArrowDown');
      await expect(canvasNode(page, 'Gamma')).toBeFocused();
      await page.keyboard.press('Alt+ArrowUp');
      await expect(canvasNode(page, 'Beta')).toBeFocused();
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(canvasNode(page, 'Alpha')).toBeFocused();
      // Nothing further left: focus stays, and the browser did not go back.
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(canvasNode(page, 'Alpha')).toBeFocused();
      expect(page.url()).toBe(url);
      await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);

      // From a selected node, the selection goes along.
      await page.keyboard.press('Enter');
      await page.keyboard.press('Alt+ArrowRight');
      await expect(canvasNode(page, 'Beta')).toBeFocused();
      await expect(canvasNode(page, 'Beta')).toHaveClass(/selected/);
      await expect(labelField(page)).toHaveValue('Beta');
    });
  });

  test.describe('with a group', () => {
    test.beforeEach(async ({ page }) => {
      await page.goto('/');
      await setEditorText(page, CONNECT);
      await expect(page.locator('.react-flow__node')).toHaveCount(4);
      await canvasSettled(page);
    });

    test('nodes and connections are named for screen readers', async ({ page }) => {
      await expect(canvasNode(page, 'Orders DB')).toHaveAttribute(
        'aria-label',
        'Service Orders DB, Database, in VPC, 1 connection',
      );
      await expect(
        page.getByRole('group', { name: 'Group VPC, Cloud, holds 2 nodes' }),
      ).toHaveCount(1);
      await expect(canvasEdge(page, 0)).toHaveAttribute(
        'aria-label',
        'Connection from Web to Orders DB',
      );
      await expect(canvasNode(page, 'Cache')).toHaveAttribute('aria-roledescription', 'node');
      await selectNode(page, 'Cache');
      await expect(liveRegion(page)).toHaveText('Selected Cache');
    });

    test('Connect to… creates an edge from the inspector, the command palette and the menu', async ({
      page,
    }) => {
      // Inspector: groups are listed but can't be picked. Cache is selected from the keyboard:
      // fourth in reading order after VPC, Web and Orders DB.
      await focusCanvas(page);
      for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
      await expect(canvasNode(page, 'Cache')).toBeFocused();
      await page.keyboard.press('Space');
      await page.locator('.inspector').getByRole('button', { name: 'Connect to…' }).click();
      const dialog = page.getByRole('dialog', { name: 'Connect Cache to…' });
      await expect(dialog).toBeVisible();
      const vpc = dialog.getByRole('option', { name: /VPC/ });
      await expect(vpc).toHaveAttribute('aria-disabled', 'true');
      await expect(vpc).toContainText('Groups are not connection ends');
      await page.keyboard.type('orders');
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      // The sides face each other, as auto layout would pick them.
      await expect.poll(() => editorDoc(page)).toContain('cache:L --> R:db');
      await expect(page.locator('.react-flow__edge')).toHaveCount(2);
      await expect(inspectorHeading(page)).toHaveText('Connection');

      // Command palette: Web's right side is taken, so the next best free sides are used.
      await selectNode(page, 'Web');
      await page.keyboard.press('ControlOrMeta+K');
      await page.keyboard.type('connect to');
      await page.keyboard.press('Enter');
      await page
        .getByRole('dialog', { name: 'Connect Web to…' })
        .getByRole('option', { name: /Cache/ })
        .click();
      await expect.poll(() => editorDoc(page)).toContain('web:B --> B:cache');

      // Context menu from the keyboard; a group gets the item disabled.
      await focusCanvas(page);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+F10');
      const menu = page.getByRole('menu', { name: 'Context menu' });
      await expect(menu.getByRole('menuitem', { name: 'Connect to…' })).toBeDisabled();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(canvasNode(page, 'Orders DB')).toBeFocused();
      await page.keyboard.press('Shift+F10');
      await menu.getByRole('menuitem', { name: 'Connect to…' }).click();
      const fromDb = page.getByRole('dialog', { name: 'Connect Orders DB to…' });
      await expect(fromDb.getByRole('option', { name: /Web/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(fromDb).toHaveCount(0);
      await expect(page.locator('.react-flow__edge')).toHaveCount(3);
    });
  });
});

const canvasZoom = (page: Page) =>
  page
    .locator('.react-flow__viewport')
    .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);

test.describe('canvas keyboard shortcuts', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, EDGES);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await canvasSettled(page);
  });

  test('Escape clears the selection', async ({ page }) => {
    await selectNode(page, 'Alpha');
    await page.keyboard.press('Escape');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
    await expect(page.locator('.inspector')).toContainText('Select a node or a connection');
  });

  test('Escape cancels a connection being drawn', async ({ page }) => {
    const from = (await canvasNode(page, 'Alpha')
      .locator('.react-flow__handle[data-handlepos="bottom"]')
      .boundingBox())!;
    const to = (await canvasNode(page, 'Gamma')
      .locator('.react-flow__handle[data-handlepos="left"]')
      .boundingBox())!;
    await canvasNode(page, 'Alpha').hover();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    await expect(page.locator('.react-flow__connection')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.react-flow__connection')).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
    await expect(page.locator('.cm-content')).not.toContainText('a:B --> L:c');
  });

  test('in focus mode, Escape clears the selection first and then leaves focus mode', async ({
    page,
  }) => {
    await selectNode(page, 'Alpha');
    await page.keyboard.press('ControlOrMeta+Shift+F');
    await expect(page.locator('#pane-editor')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
    await expect(page.locator('#pane-editor')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('#pane-editor')).toBeVisible();
  });

  test('Ctrl+A on the canvas selects every node, but not in the code editor', async ({ page }) => {
    // setEditorText pressed Ctrl+A in the editor: that selected text, not nodes.
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + 20, pane.y + 20);
    await page.keyboard.press('ControlOrMeta+A');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(3);
    await expect(page.locator('.inspector')).toContainText('3 selected');
  });

  test('Shift+0 zooms to 100%, Shift+1 fits the diagram, Shift+2 fits the selection', async ({
    page,
  }) => {
    await selectNode(page, 'Gamma');
    await page.keyboard.press('Shift+Digit0');
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 2);

    await page.keyboard.press('Shift+Digit2');
    const flow = (await page.locator('.react-flow').boundingBox())!;
    await expect
      .poll(async () => {
        const b = (await canvasNode(page, 'Gamma').boundingBox())!;
        return Math.abs(b.x + b.width / 2 - (flow.x + flow.width / 2));
      })
      .toBeLessThan(4);
    const zoomed = await canvasZoom(page);
    expect(zoomed).toBeGreaterThan(1);

    await page.keyboard.press('Shift+Digit1');
    await expect.poll(() => canvasZoom(page)).toBeLessThan(zoomed);
    for (const label of ['Alpha', 'Beta', 'Gamma'])
      await expect(canvasNode(page, label)).toBeInViewport({ ratio: 0.99 });
  });

  test('shortcuts leave text fields alone', async ({ page }) => {
    await selectNode(page, 'Alpha');
    const label = page.locator('.inspector label', { hasText: 'Label' }).locator('input');
    await label.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Digit1');
    await page.keyboard.press('ControlOrMeta+A');
    await expect(label).toHaveValue('Alpha!');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
  });
});

test.describe('re-fitting the view', () => {
  const transform = (page: Page) =>
    page.locator('.react-flow__viewport').evaluate((el) => getComputedStyle(el).transform);

  test('clicks and key presses keep the re-fit on pane changes; panning ends it', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, EDGES);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await selectNode(page, 'Alpha');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ArrowRight');
    let before = await transform(page);
    await page.getByRole('button', { name: 'Palette', exact: true }).click();
    await expect.poll(() => transform(page)).not.toBe(before);

    // Panning by hand moves the view: from now on the canvas keeps it.
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.move(pane.x + 20, pane.y + 20);
    await page.mouse.down();
    await page.mouse.move(pane.x + 80, pane.y + 60, { steps: 6 });
    await page.mouse.up();
    before = await transform(page);
    await page.getByRole('button', { name: 'Properties', exact: true }).click();
    await expect(page.locator('#pane-inspector')).toBeHidden();
    await page.waitForTimeout(300);
    expect(await transform(page)).toBe(before);
  });
});

const TERRAFORM = {
  name: 'main.tf',
  mimeType: 'text/plain',
  buffer: Buffer.from(`
    resource "aws_vpc" "main" {}
    resource "aws_subnet" "app" { vpc_id = aws_vpc.main.id }
    resource "aws_instance" "api" { subnet_id = aws_subnet.app.id }
    resource "aws_db_instance" "orders" { subnet = aws_subnet.app.id }
    resource "aws_lb" "public" { target = aws_instance.api.id }
  `),
};

const notice = (page: Page) => page.locator('.status-notice');

test.describe('importing over unsaved changes', () => {
  test.beforeEach(async ({ page }) => {
    // The <input type=file> path, so Playwright can choose files.
    await page.addInitScript(() => {
      delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    });
  });

  test('asks first, and Cancel leaves the document alone', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    let chooserOpened = false;
    page.on('filechooser', () => (chooserOpened = true));
    await menuAction(page, 'File', /Import infrastructure/);
    const dialog = page.getByRole('dialog', { name: 'Import infrastructure' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('untitled.mmd has unsaved changes');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(chooserOpened).toBe(false);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    // Escape cancels too.
    await menuAction(page, 'File', /Import infrastructure/);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(chooserOpened).toBe(false);
  });

  test('Replace imports into this document, and Undo brings the old contents back', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await menuAction(page, 'File', /Import infrastructure/);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('dialog').getByRole('button', { name: 'Replace' }).click();
    await (await chooser).setFiles(TERRAFORM);
    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await expect(page.locator('.file-name')).toHaveText('untitled.mmd');
    await expect(notice(page)).toContainText('Imported 5 resources');
    await notice(page).getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(page.locator('.cm-content')).toContainText('service db(database)[Orders DB]');
    await expect(notice(page)).toHaveCount(0);
  });

  test('Open as new document leaves the file and starts an untitled one', async ({ page }) => {
    await page.goto('/');
    const open = page.waitForEvent('filechooser');
    await menuAction(page, 'File', 'Open…');
    await (
      await open
    ).setFiles({ name: 'plain.mmd', mimeType: 'text/plain', buffer: Buffer.from(SIMPLE) });
    await expect(page.locator('.file-name')).toHaveText('plain.mmd');
    await setEditorText(page, SIMPLE.replace('[Web]', '[Web app]'));
    await expect(page).toHaveTitle(/^• plain\.mmd/);

    await menuAction(page, 'File', /Import infrastructure/);
    const dialog = page.getByRole('dialog', { name: 'Import infrastructure' });
    await expect(dialog).toContainText('plain.mmd has unsaved changes');
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Open as new document' }).click();
    await (await chooser).setFiles(TERRAFORM);
    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await expect(page.locator('.file-name')).toHaveText('untitled.mmd');
    await expect(page).toHaveTitle(/^• untitled\.mmd/);
    // A new document: nothing to undo back into the old one.
    await expect(notice(page)).toContainText('Imported 5 resources');
    await expect(notice(page).getByRole('button', { name: 'Undo' })).toHaveCount(0);
  });

  test('with no unsaved changes it imports straight away', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    const chooser = page.waitForEvent('filechooser');
    await menuAction(page, 'File', /Import infrastructure/);
    await (await chooser).setFiles(TERRAFORM);
    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('undo messages', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('deleting a group says what went, and Undo restores it', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await canvasNode(page, 'VPC').locator('.arch-group-title').click();
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__node')).toHaveCount(0);
    await expect(notice(page)).toContainText('Deleted VPC and 2 more');
    await notice(page).getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(notice(page)).toHaveCount(0);
  });

  test('deleting from the inspector is announced too', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await selectNode(page, 'Web');
    await page.locator('.inspector').getByRole('button', { name: 'Delete' }).click();
    await expect(notice(page)).toContainText('Deleted Web');
    await notice(page).getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });

  test('auto layout can be undone from its message', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    const before = await editorDoc(page);
    await page.getByRole('button', { name: 'Auto layout ↓' }).click();
    await expect(notice(page)).toContainText('Auto layout applied');
    await expect.poll(() => editorDoc(page)).not.toBe(before);
    await notice(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => editorDoc(page)).toBe(before);
  });

  test('paste can be undone from its message', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await selectNode(page, 'Alpha');
    await page.keyboard.press('ControlOrMeta+C');
    await page.keyboard.press('ControlOrMeta+V');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await expect(notice(page)).toContainText('Pasted Alpha');
    await notice(page).getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });

  test('a later edit retires the Undo button, so it never undoes something else', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await selectNode(page, 'Alpha');
    await page.keyboard.press('Delete');
    await expect(notice(page)).toContainText('Deleted Alpha');
    await selectNode(page, 'Beta');
    await page.keyboard.press('ArrowRight');
    await expect(notice(page)).toHaveCount(0);
  });

  test('messages fade after 6 seconds, unless pointed at; the save state stays', async ({
    page,
  }) => {
    // About 24 s of it is waiting for messages to fade, too close to the default 30 s limit.
    test.slow();
    await page.goto('/');
    await setEditorText(page, PLACED);
    await selectNode(page, 'Alpha');
    await page.keyboard.press('Delete');
    await expect(notice(page)).toContainText('Deleted Alpha');
    await expect(page.getByRole('status')).toContainText('Unsaved');
    await page.waitForTimeout(4000);
    await expect(notice(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0, { timeout: 4000 });
    await expect(page.getByRole('status')).toContainText('Unsaved');

    // Pointing at a message keeps it.
    await selectNode(page, 'Beta');
    await page.keyboard.press('Delete');
    await notice(page).hover();
    await page.waitForTimeout(7000);
    await expect(notice(page)).toContainText('Deleted Beta');
    await page.mouse.move(10, 10);
    await expect(notice(page)).toHaveCount(0, { timeout: 8000 });
  });
});

test.describe('default layout by window width', () => {
  const editorBox = (page: Page) => page.locator('#pane-editor').boundingBox();

  test('mid-sized windows start with the editor above the canvas at about a third', async ({
    page,
  }) => {
    // The suite's default viewport, 1440x900.
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'above');
    const workspace = (await page.locator('.workspace').boundingBox())!;
    const editor = (await editorBox(page))!;
    const stage = (await page.locator('.stage').boundingBox())!;
    expect(editor.height / workspace.height).toBeCloseTo(0.35, 1);
    expect(editor.y + editor.height).toBeLessThanOrEqual(stage.y + 1);
    expect(editor.width).toBeCloseTo(stage.width, 0);
    // The canvas gets the whole width between palette and properties.
    expect((await page.locator('#pane-palette').boundingBox())!.width).toBeCloseTo(224, 0);
    expect((await page.locator('#pane-inspector').boundingBox())!.width).toBeCloseTo(256, 0);
    expect(stage.width).toBeGreaterThan(900);
    await expect(
      (await openMenu(page, 'View')).getByRole('menuitemradio', {
        name: 'Code editor above the canvas',
      }),
    ).toHaveAttribute('aria-checked', 'true');
  });

  test('wide and narrow windows keep the editor beside the canvas', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/');
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'beside');
    expect((await editorBox(page))!.width).toBeCloseTo(360, 0);
    await page.setViewportSize({ width: 1000, height: 700 });
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'beside');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'above');
  });

  test('once the user changes the layout it is stored and wins over the window size', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'above');
    const height = Math.round((await editorBox(page))!.height);
    const row = page.getByRole('separator', { name: 'Resize code editor', exact: true });
    await row.focus();
    await page.keyboard.press('ArrowDown');
    await expect(row).toHaveAttribute('aria-valuenow', String(height + 16));

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.reload();
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'above');
    expect((await editorBox(page))!.height).toBeCloseTo(height + 16, 0);

    // Reset layout goes back to following the window.
    await menuAction(page, 'View', 'Reset layout');
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'beside');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('.workspace')).toHaveAttribute('data-editor', 'above');
  });
});

test.describe('narrow windows', () => {
  test.use({ viewport: { width: 1000, height: 700 } });
  const inspector = (page: Page) => page.locator('#pane-inspector');

  test('the properties panel opens on selection and closes when it clears', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(inspector(page)).toBeHidden();
    await selectNode(page, 'Alpha');
    await expect(inspector(page)).toBeVisible();
    await expect(page.locator('.inspector').getByLabel('Label')).toHaveValue('Alpha');
    await page.keyboard.press('Escape');
    await expect(inspector(page)).toBeHidden();
    // Nothing of this is stored.
    expect(await page.evaluate(() => localStorage.getItem('opsdraw:layout'))).toBeNull();
  });

  test('opened by hand, the panel stays open when the selection clears', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await page.getByRole('button', { name: 'Show properties' }).click();
    await expect(inspector(page)).toBeVisible();
    await selectNode(page, 'Alpha');
    await page.keyboard.press('Escape');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
    await expect(inspector(page)).toBeVisible();
  });

  test('controls whose text is hidden get a tooltip', async ({ page }) => {
    const tooltip = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el, '::after').content);
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'Search commands' });
    await expect(trigger.locator('.command-trigger-label')).toBeHidden();
    await trigger.hover();
    await expect.poll(() => tooltip('.command-trigger')).toContain('Search commands');

    // In a narrow stage the view tabs keep only their icons.
    await page.getByRole('button', { name: 'Palette', exact: true }).click();
    await page.setViewportSize({ width: 800, height: 700 });
    const tab = page.getByRole('tab', { name: 'Mermaid preview' });
    await expect(tab.locator('.tab-label')).toHaveCSS('position', 'absolute');
    await tab.hover();
    await expect.poll(() => tooltip('[role=tab]:hover')).toContain('Mermaid preview');

    // With room for the text, no tooltip.
    await page.setViewportSize({ width: 1600, height: 900 });
    await trigger.hover();
    await expect.poll(() => tooltip('.command-trigger')).toBe('none');
  });
});

test.describe('fitting large diagrams', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    });
  });

  const SPREAD = `architecture-beta
  group left(cloud)[Left side]
  group right(cloud)[Right side]
  service a(server)[Alpha] in left
  service b(database)[Beta] in right
  %% @pos left 40 40 320 220
  %% @pos a 120 80
  %% @pos right 3600 1800 320 220
  %% @pos b 120 80
`;

  async function openText(page: Page, name: string, text: string) {
    const chooser = page.waitForEvent('filechooser');
    await menuAction(page, 'File', 'Open…');
    await (await chooser).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await expect(page.locator('.file-name')).toHaveText(name);
  }

  test('never zooms below 75%; a diagram too big is centred on its top-left group', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    await openText(page, 'spread.mmd', SPREAD);
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(0.75, 2);
    const flow = (await page.locator('.react-flow').boundingBox())!;
    await expect
      .poll(async () => {
        const g = (await canvasNode(page, 'Left side').boundingBox())!;
        return Math.max(
          Math.abs(g.x + g.width / 2 - (flow.x + flow.width / 2)),
          Math.abs(g.y + g.height / 2 - (flow.y + flow.height / 2)),
        );
      })
      .toBeLessThan(4);
    await expect(canvasNode(page, 'Right side')).not.toBeInViewport();

    // Shift+1 fits the same way.
    await canvasNode(page, 'Alpha').click();
    await page.keyboard.press('Shift+Digit0');
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(1, 2);
    await page.keyboard.press('Shift+Digit1');
    await expect.poll(() => canvasZoom(page)).toBeCloseTo(0.75, 2);
  });

  test('a diagram that fits is fitted as before', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    await openText(page, 'simple.mmd', SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect.poll(() => canvasZoom(page)).toBeGreaterThan(0.75);
    for (const label of ['VPC', 'Web', 'Orders DB'])
      await expect(canvasNode(page, label).first()).toBeInViewport({ ratio: 0.99 });
  });
});

test.describe('adding from the palette', () => {
  const tile = (page: Page, title: string) => page.locator(`.palette .tile[title="${title}"]`);

  test('a click with nothing selected adds the node in the middle of the view', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await tile(page, 'Firewall').hover();
    await expect(tile(page, 'Firewall').locator('.tile-plus')).toHaveCSS('opacity', '1');
    await tile(page, 'Firewall').click();
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await expect.poll(() => editorDoc(page)).toContain('[Firewall]');
    const added = canvasNode(page, 'Firewall');
    await expect(added).toHaveClass(/selected/);
    const flow = (await page.locator('.react-flow').boundingBox())!;
    const box = (await added.boundingBox())!;
    // On the 8px grid, so within a few pixels of the centre.
    expect(Math.abs(box.x + box.width / 2 - (flow.x + flow.width / 2))).toBeLessThan(12);
    expect(Math.abs(box.y + box.height / 2 - (flow.y + flow.height / 2))).toBeLessThan(12);

    // Shapes add too.
    await page.keyboard.press('Escape');
    await tile(page, 'Group').click();
    await expect(page.locator('.react-flow__node.react-flow__node-group')).toHaveCount(1);
  });

  test('with a node selected, a click changes its icon instead', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, PLACED);
    await selectNode(page, 'Alpha');
    await expect(tile(page, 'Firewall').locator('.tile-plus')).toHaveCount(0);
    await tile(page, 'Firewall').click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect.poll(() => editorDoc(page)).not.toContain('service a(server)');
  });
});

test.describe('saving by download', () => {
  test.beforeEach(async ({ page }) => {
    // A browser without the File System Access API (Firefox, Safari).
    await page.addInitScript(() => {
      delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
      delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
  });

  test('Save is labelled Download .mmd, and the status says what was downloaded', async ({
    page,
  }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    const file = await openMenu(page, 'File');
    await expect(file.getByRole('menuitem')).toHaveText([
      'New',
      'New from template…',
      /Open…/,
      /Download \.mmd/,
      /Save as…/,
      'Import infrastructure…',
    ]);
    const download = page.waitForEvent('download');
    await file.getByRole('menuitem', { name: /Download \.mmd/ }).click();
    expect((await download).suggestedFilename()).toBe('untitled.mmd');
    await expect(page.getByRole('status')).toContainText('Downloaded untitled.mmd');
    await expect(page.getByRole('status')).not.toContainText('Saved');
  });

  test('the discard question names the file and the age of the changes', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page).toHaveTitle(/^• /);
    const asked = new Promise<string>((resolve) =>
      page.once('dialog', (d) => {
        resolve(d.message());
        void d.dismiss();
      }),
    );
    await menuAction(page, 'File', /^New$/);
    expect(await asked).toMatch(
      /^Discard unsaved changes to untitled\.mmd\? The oldest is from \d+ seconds? ago\.$/,
    );
    // Dismissed: the work stays.
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });
});

test.describe('Help menu', () => {
  test('links to the shortcuts, the docs and the issue tracker', async ({ page, context }) => {
    // Answer the GitHub pages locally; the test checks where the links go, not GitHub.
    await context.route('https://github.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>stub</title>' }),
    );
    await page.goto('/');
    const help = await openMenu(page, 'Help');
    await expect(help.getByRole('menuitem')).toHaveText([
      'Keyboard shortcuts',
      'Documentation',
      'Report a problem',
      'About OpsDraw',
    ]);
    for (const [item, url] of [
      ['Keyboard shortcuts', 'https://github.com/eran132/opsdraw#keyboard-shortcuts'],
      ['Documentation', 'https://github.com/eran132/opsdraw#readme'],
      ['Report a problem', 'https://github.com/eran132/opsdraw/issues/new'],
    ] as const) {
      const opened = context.waitForEvent('page');
      await menuAction(page, 'Help', item);
      const tab = await opened;
      await tab.waitForLoadState();
      expect(tab.url()).toBe(url);
      await tab.close();
    }
  });

  test('About shows the license line, which is no longer in the status bar', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.statusbar')).not.toContainText('Apache-2.0');
    await menuAction(page, 'Help', 'About OpsDraw');
    const about = page.getByRole('dialog', { name: /OpsDraw/ });
    await expect(about).toContainText('Apache-2.0');
    await expect(about).toContainText('not affiliated');
    await about.getByRole('button', { name: 'Close' }).click();
    await expect(about).toBeHidden();
  });
});

test.describe('editing labels in place', () => {
  // The fixture's nodes are placed for the wide layout, with the editor beside the canvas.
  test.use({ viewport: { width: 1600, height: 900 } });
  const field = (page: Page) => page.locator('.react-flow .label-input');
  const inspectorLabel = (page: Page) =>
    page.locator('.inspector label', { hasText: 'Label' }).locator('input');
  const code = (page: Page) => page.locator('.cm-content');

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, EDGES);
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
    await canvasSettled(page);
  });

  test('double-click a node, type and press Enter: one undo step', async ({ page }) => {
    await canvasNode(page, 'Alpha').dblclick();
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue('Alpha');
    // The whole label is selected, so typing replaces it; the inspector follows as it is typed.
    await page.keyboard.type('Gateway');
    await expect(inspectorLabel(page)).toHaveValue('Gateway');
    await expect(code(page)).toContainText('service a(server)[Alpha]');
    await page.keyboard.press('Enter');
    await expect(field(page)).toHaveCount(0);
    await expect(canvasNode(page, 'Gateway')).toHaveClass(/selected/);
    await expect(code(page)).toContainText('service a(server)[Gateway]');
    await expect(code(page)).toContainText('service b(database)[Beta]');
    await page.keyboard.press('ControlOrMeta+Z');
    await expect(code(page)).toContainText('service a(server)[Alpha]');
  });

  test('Escape cancels the edit and keeps the selection', async ({ page }) => {
    await canvasNode(page, 'Alpha').dblclick();
    await page.keyboard.type('Nope');
    await page.keyboard.press('Escape');
    await expect(field(page)).toHaveCount(0);
    await expect(canvasNode(page, 'Alpha')).toHaveClass(/selected/);
    await expect(inspectorLabel(page)).toHaveValue('Alpha');
    await expect(code(page)).toContainText('service a(server)[Alpha]');
    // The next Escape clears the selection.
    await page.keyboard.press('Escape');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
  });

  test('a click outside commits the edit', async ({ page }) => {
    await canvasNode(page, 'Beta').dblclick();
    await page.keyboard.type('  Users DB  ');
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + 20, pane.y + 20);
    await expect(field(page)).toHaveCount(0);
    // Trimmed, as the file keeps it.
    await expect(code(page)).toContainText('service b(database)[Users DB]');
  });

  test('double-click a connection label to edit it', async ({ page }) => {
    const box = (await page
      .locator('.react-flow__edge-textwrapper', { hasText: 'reads' })
      .boundingBox())!;
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await expect(field(page)).toHaveValue('reads');
    await expect(inspectorHeading(page)).toHaveText('Connection');
    await page.keyboard.type('writes');
    await expect(inspectorLabel(page)).toHaveValue('writes');
    await page.keyboard.press('Enter');
    await expect(code(page)).toContainText('a:R -[writes]-> L:b');
    await expect(code(page)).toContainText('b:B --> T:c');
    await expect(
      page.locator('.react-flow__edge-textwrapper', { hasText: 'writes' }),
    ).toBeVisible();
  });

  test('double-click a connection without a label to add one', async ({ page }) => {
    const p = await edgePoint(page, 1, 0.5);
    await page.mouse.dblclick(p.x, p.y);
    await expect(field(page)).toHaveValue('');
    await page.keyboard.type('stores');
    await page.keyboard.press('Enter');
    await expect(code(page)).toContainText('b:B -[stores]-> T:c');
    await expect(code(page)).toContainText('a:R -[reads]-> L:b');
  });

  test('F2 or Enter on the selection starts editing', async ({ page }) => {
    await selectNode(page, 'Beta');
    await page.keyboard.press('F2');
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('Cache');
    await page.keyboard.press('Enter');
    await expect(code(page)).toContainText('service b(database)[Cache]');

    await clickEdgeLabel(page, 'reads');
    await expect(canvasEdge(page, 0)).toHaveClass(/selected/);
    await page.keyboard.press('Enter');
    await expect(field(page)).toHaveValue('reads');
    // Emptying a connection's label takes it off.
    await page.keyboard.press('Delete');
    await page.keyboard.press('Enter');
    await expect(code(page)).toContainText('a:R --> L:b');
  });

  test('keys typed in the field stay in it', async ({ page }) => {
    await selectNode(page, 'Alpha');
    await page.keyboard.press('F2');
    await expect(field(page)).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Delete');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Digit1');
    await expect(field(page)).toHaveValue('Alp!');
    await page.waitForTimeout(500); // longer than an arrow-key nudge takes to be written
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
    await expect(code(page)).toContainText('%% @pos a 40 40');
    await page.keyboard.press('Enter');
    await expect(code(page)).toContainText('service a(server)[Alp!]');
    await expect(code(page)).toContainText('%% @pos a 40 40');
  });

  test('double-click a group to edit its title', async ({ page }) => {
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await page.locator('.arch-group-title').dblclick();
    await expect(field(page)).toHaveValue('VPC');
    await page.keyboard.type('Network');
    await page.keyboard.press('Enter');
    await expect(code(page)).toContainText('group vpc(cloud)[Network]');
    await expect(page.locator('.arch-group-title')).toHaveText('Network');
  });
});

test.describe('context menu', () => {
  // The fixture's nodes are placed for the wide layout, with the editor beside the canvas.
  test.use({ viewport: { width: 1600, height: 900 } });
  const menu = (page: Page) => page.getByRole('menu', { name: 'Context menu' });
  const item = (page: Page, name: string) => menu(page).getByRole('menuitem', { name });
  const code = (page: Page) => page.locator('.cm-content');
  /** An empty spot of the canvas, away from the nodes, the controls and the minimap. */
  const emptySpot = async (page: Page) => {
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    return { x: pane.x + 20, y: pane.y + 20 };
  };

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, EDGES);
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
    await canvasSettled(page);
  });

  test('right-click an unselected node selects it first', async ({ page }) => {
    await selectNode(page, 'Alpha');
    await canvasNode(page, 'Beta').click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    await expect(canvasNode(page, 'Beta')).toHaveClass(/selected/);
    await expect(canvasNode(page, 'Alpha')).not.toHaveClass(/selected/);
    await expect(item(page, 'Edit label')).toBeFocused();
    // Right-clicking inside a multi-selection keeps it.
    await page.keyboard.press('Escape');
    await canvasNode(page, 'Alpha').click({ modifiers: ['Shift'] });
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(2);
    await canvasNode(page, 'Alpha').click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(2);
    // Editing a label and revealing code are for one node.
    await expect(item(page, 'Edit label')).toHaveCount(0);
    await expect(item(page, 'Duplicate')).toBeVisible();
  });

  test('Duplicate is one undo step', async ({ page }) => {
    await canvasNode(page, 'Alpha').click({ button: 'right' });
    await item(page, 'Duplicate').click();
    await expect(menu(page)).toHaveCount(0);
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await page.keyboard.press('ControlOrMeta+Z');
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });

  test('Color sets the style of the node', async ({ page }) => {
    await canvasNode(page, 'Alpha').click({ button: 'right' });
    await item(page, 'Color').hover();
    await menu(page).getByRole('menuitemradio', { name: 'Teal' }).click();
    await expect(code(page)).toContainText('%% @style a fill=teal stroke=teal');
    await page.keyboard.press('ControlOrMeta+Z');
    await expect(code(page)).not.toContainText('@style a');
  });

  test('the keyboard opens the menu and a submenu', async ({ page }) => {
    await selectNode(page, 'Gamma');
    await page.keyboard.press('Shift+F10');
    await expect(item(page, 'Edit label')).toBeFocused();
    await page.keyboard.press('c'); // first item starting with C: Change icon…
    await page.keyboard.press('c'); // then Color
    await expect(item(page, 'Color')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    const blue = menu(page).getByRole('menuitemradio', { name: 'Blue' });
    await expect(blue).toBeFocused();
    // Back to the parent item, then in again.
    await page.keyboard.press('ArrowLeft');
    await expect(item(page, 'Color')).toBeFocused();
    await expect(blue).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(blue).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu(page)).toHaveCount(0);
    await expect(code(page)).toContainText('%% @style c fill=blue stroke=blue');
  });

  test('Shift+F10 opens the menu and Escape gives focus back to the node', async ({ page }) => {
    await selectNode(page, 'Alpha');
    await page.keyboard.press('Shift+F10');
    await expect(menu(page)).toBeVisible();
    await expect(item(page, 'Edit label')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    // The click gave the node keyboard focus (D35); the menu gives it back there.
    await expect(canvasNode(page, 'Alpha')).toBeFocused();
    // The selection stays; the next Escape clears it, as usual.
    await expect(canvasNode(page, 'Alpha')).toHaveClass(/selected/);
    await page.keyboard.press('Escape');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
  });

  test('Edit label opens the in-place editor', async ({ page }) => {
    await canvasNode(page, 'Beta').click({ button: 'right' });
    await item(page, 'Edit label').click();
    const field = page.locator('.react-flow .label-input');
    await expect(field).toBeFocused();
    await page.keyboard.type('Cache');
    await page.keyboard.press('Enter');
    await expect(code(page)).toContainText('service b(database)[Cache]');
  });

  test('Delete removes the node, with an Undo message', async ({ page }) => {
    await canvasNode(page, 'Gamma').click({ button: 'right' });
    await item(page, 'Delete').click();
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(notice(page)).toContainText('Deleted Gamma');
  });

  test('Reveal in code selects the node in the editor', async ({ page }) => {
    await canvasNode(page, 'Beta').click({ button: 'right' });
    await item(page, 'Reveal in code').click();
    await expect(code(page)).toBeFocused();
    await expect
      .poll(() => page.evaluate(() => document.getSelection()?.toString()))
      .toBe('  service b(database)[Beta]');
  });

  test('Change icon… goes to the icon field', async ({ page }) => {
    await canvasNode(page, 'Beta').click({ button: 'right' });
    await item(page, 'Change icon…').click();
    const field = page.locator('.inspector [data-field="icon"]');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('database');
  });

  test('Move to group puts a node in a group and takes it out', async ({ page }) => {
    await setEditorText(page, SIMPLE);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await canvasSettled(page);
    await canvasNode(page, 'Web').click({ button: 'right' });
    await item(page, 'Move to group').click();
    const none = menu(page).getByRole('menuitemradio', { name: 'No group' });
    await expect(none).toBeFocused();
    await expect(menu(page).getByRole('menuitemradio', { name: 'VPC' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await none.click();
    await expect(code(page)).toContainText('service web(server)[Web]');
    await expect(code(page)).not.toContainText('[Web] in vpc');
    await expect(code(page)).toContainText('service db(database)[Orders DB] in vpc');

    await canvasNode(page, 'Web').click({ button: 'right' });
    await item(page, 'Move to group').hover();
    await menu(page).getByRole('menuitemradio', { name: 'VPC' }).click();
    await expect(code(page)).toContainText('service web(server)[Web] in vpc');
    // A group is not offered as a place for itself.
    await page.locator('.arch-group-title').click({ button: 'right' });
    await item(page, 'Move to group').hover();
    await expect(menu(page).getByRole('menuitemradio')).toHaveCount(1);
  });

  test('right-click a connection: Reverse, then Delete', async ({ page }) => {
    const p = await edgePoint(page, 1, 0.5);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect(canvasEdge(page, 1)).toHaveClass(/selected/);
    await expect(item(page, 'Reverse')).toBeVisible();
    await item(page, 'Reverse').click();
    await expect(code(page)).toContainText('c:T --> B:b');
    await expect(code(page)).toContainText('a:R -[reads]-> L:b');
    await page.keyboard.press('ControlOrMeta+Z');
    await expect(code(page)).toContainText('b:B --> T:c');

    const box = (await page
      .locator('.react-flow__edge-textwrapper', { hasText: 'reads' })
      .boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
    await item(page, 'Delete').click();
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(code(page)).not.toContainText('reads');
    await expect(code(page)).toContainText('b:B --> T:c');
  });

  test('connection arrows can be changed', async ({ page }) => {
    const p = await edgePoint(page, 1, 0.5);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await item(page, 'Arrows').click();
    await menu(page).getByRole('menuitemradio', { name: 'Both' }).click();
    await expect(code(page)).toContainText('b:B <--> T:c');
  });

  test('right-click the empty canvas: Fit diagram', async ({ page }) => {
    const alpha = canvasNode(page, 'Alpha');
    const before = (await alpha.boundingBox())!;
    const at = await emptySpot(page);
    // Pan the view away, far enough that a node leaves the canvas.
    await page.mouse.move(at.x, at.y + 40);
    await page.mouse.down();
    await page.mouse.move(at.x + 600, at.y + 140, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await alpha.boundingBox())!.x).toBeGreaterThan(before.x + 300);
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await expect(item(page, 'Paste')).toBeFocused();
    await item(page, 'Fit diagram').click();
    await expect(menu(page)).toHaveCount(0);
    // Every node is back in view.
    const pane = (await page.locator('.react-flow').boundingBox())!;
    await expect
      .poll(async () => {
        const boxes = await page
          .locator('.react-flow__node')
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
        return boxes.every(
          (b) =>
            b.left >= pane.x - 1 &&
            b.top >= pane.y - 1 &&
            b.right <= pane.x + pane.width + 1 &&
            b.bottom <= pane.y + pane.height + 1,
        );
      })
      .toBe(true);
    expect((await alpha.boundingBox())!.x).toBeLessThan(before.x + 100);
  });

  test('right-click the empty canvas: Add… opens the command palette', async ({ page }) => {
    await selectNode(page, 'Alpha');
    const at = await emptySpot(page);
    await page.mouse.click(at.x, at.y, { button: 'right' });
    // As a click there, it clears the selection.
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
    await expect(item(page, 'Auto layout →')).toBeVisible();
    await item(page, 'Add…').click();
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Command palette' })).toBeFocused();
  });

  test('a click outside closes the menu', async ({ page }) => {
    await canvasNode(page, 'Alpha').click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    const at = await emptySpot(page);
    await page.mouse.click(at.x, at.y);
    await expect(menu(page)).toHaveCount(0);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });

  test('the menu stays inside the window', async ({ page }) => {
    // Near the right edge and low down (above the minimap): it opens to the left and upwards.
    const pane = (await page.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + pane.width - 5, pane.y + pane.height - 160, {
      button: 'right',
    });
    await expect(menu(page)).toBeVisible();
    const box = (await menu(page).boundingBox())!;
    const size = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  });
});

test.describe('selection is linked between the editor and the canvas', () => {
  test.use({ viewport: { width: 1600, height: 900 } });
  const LINKED = `architecture-beta
  group vpc(cloud)[VPC]
  service web(server)[Web] in vpc
  service db(database)[Orders DB] in vpc
  service far(server)[Far away]

  web:R --> L:db
  %% @pos vpc 40 40 480 240
  %% @pos web 40 80
  %% @pos db 280 80
  %% @pos far 3000 2400
  %% @style web fill=blue
`;
  const line = (page: Page, text: string) =>
    page.locator('.cm-line').filter({ hasText: text }).first();
  const viewport = (page: Page) =>
    page.locator('.react-flow__viewport').evaluate((el) => (el as HTMLElement).style.transform);

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, LINKED);
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await canvasSettled(page);
  });

  test('selecting a node marks its line and dims its directives, without taking the focus', async ({
    page,
  }) => {
    await selectNode(page, 'Web');
    const marked = page.locator('.cm-line.cm-sync-selected');
    await expect(marked).toHaveCount(1);
    await expect(marked).toHaveText('  service web(server)[Web] in vpc');
    const dimmed = page.locator('.cm-line.cm-sync-directive');
    await expect(dimmed).toHaveText(['  %% @pos web 40 80', '  %% @style web fill=blue']);
    // Told apart by a bar at the line start, not by color alone.
    await expect(marked).toHaveCSS('border-left-style', 'solid');
    await expect(dimmed.first()).toHaveCSS('border-left-style', 'dashed');
    await expect(page.locator('.cm-content')).not.toBeFocused();

    // Every node of a multi-selection is marked.
    await canvasNode(page, 'Orders DB').click({ modifiers: ['Shift'] });
    await expect(marked).toHaveCount(2);
    await expect(dimmed).toHaveCount(3);

    // A connection marks its line; clearing the selection clears the marks.
    await page.keyboard.press('Escape');
    await expect(marked).toHaveCount(0);
    await expect(dimmed).toHaveCount(0);
  });

  test('the cursor on a connection or a directive line selects it on the canvas', async ({
    page,
  }) => {
    await line(page, 'web:R --> L:db').click();
    await expect(inspectorHeading(page)).toHaveText('Connection');
    await expect(page.locator('.react-flow__edge.selected')).toHaveCount(1);
    await expect(page.locator('.cm-line.cm-sync-selected')).toHaveText('  web:R --> L:db');
    // The cursor stays in the editor.
    await expect(page.locator('.cm-content')).toBeFocused();

    await line(page, '%% @pos db').click();
    await expect(canvasNode(page, 'Orders DB')).toHaveClass(/selected/);
    await expect(page.locator('.inspector').getByLabel('Label', { exact: true })).toHaveValue(
      'Orders DB',
    );

    // A line without an item leaves the selection alone.
    await page.keyboard.press('ControlOrMeta+Home');
    await page.waitForTimeout(400);
    await expect(canvasNode(page, 'Orders DB')).toHaveClass(/selected/);
  });

  test('the canvas pans to an item off-screen, and only then', async ({ page }) => {
    const before = await viewport(page);
    await line(page, 'service db(').click();
    await expect(canvasNode(page, 'Orders DB')).toHaveClass(/selected/);
    await page.waitForTimeout(300);
    expect(await viewport(page)).toBe(before);

    await expect(canvasNode(page, 'Far away')).not.toBeInViewport();
    await line(page, 'service far(').click();
    await expect(canvasNode(page, 'Far away')).toHaveClass(/selected/);
    await expect(canvasNode(page, 'Far away')).toBeInViewport();
    expect(await viewport(page)).not.toBe(before);
  });

  test('typing in the editor does not change the canvas selection', async ({ page }) => {
    await selectNode(page, 'Web');
    // An empty line: the selection stays.
    await page.locator('.cm-line').nth(5).click();
    await page.keyboard.type('  service extra(server)[Extra]', { delay: 20 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('  extra:R --> L:web', { delay: 20 });
    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await page.waitForTimeout(500);
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
    await expect(canvasNode(page, 'Web')).toHaveClass(/selected/);
    await expect(page.locator('.react-flow__edge.selected')).toHaveCount(0);
    // The marks follow the text as it moves.
    await expect(page.locator('.cm-line.cm-sync-selected')).toHaveText(
      '  service web(server)[Web] in vpc',
    );
  });
});

test.describe('empty canvas and templates', () => {
  const card = (page: Page) => page.locator('.empty-card');
  const picker = (page: Page) => page.getByRole('dialog', { name: 'Start from a template' });
  /** Templates and a node each one draws, by the name the picker shows. */
  const TEMPLATE_NODES: [string, string, string][] = [
    ['Three-tier web app', 'App server 1', 'title: Three-tier web application'],
    ['Kubernetes platform', 'GitOps controller', 'title: Kubernetes platform'],
    ['Event-driven', 'Orders queue', 'title: Event-driven serverless application'],
    ['Data platform', 'Data warehouse', 'title: Data platform'],
    ['Homelab', 'Reverse proxy', 'title: Homelab'],
    ['Hybrid on-prem and cloud', 'Kubernetes cluster', 'title: Hybrid on-premises and cloud'],
  ];

  test.beforeEach(async ({ page }) => {
    // The <input type=file> path and downloads, so Playwright can choose and save files.
    await page.addInitScript(() => {
      delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
      delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
  });

  test('the demo opens on the sample; File › New shows the empty-canvas card', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.react-flow__node')).toHaveCount(9);
    await expect(card(page)).toHaveCount(0);
    await menuAction(page, 'File', /^New$/);
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText('This diagram is empty');
    await expect(card(page)).toContainText(
      `Drag an icon from the palette or press ${process.platform === 'darwin' ? '⌘K' : 'Ctrl+K'}`,
    );
    const buttons = card(page).getByRole('button');
    await expect(buttons).toHaveText([
      'Start from a template',
      'Import infrastructure…',
      'Open a .mmd file',
    ]);
    await expect(buttons.first()).toHaveClass(/primary/);
    // Adding a node by hand takes the card away; deleting it brings it back.
    await page.locator('.palette .tile[title="Server"]').click();
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await expect(card(page)).toHaveCount(0);
    await selectNode(page, 'Server');
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__node')).toHaveCount(0);
    await expect(card(page)).toBeVisible();
  });

  test('the card does not show over the Mermaid preview', async ({ page }) => {
    await page.goto('/');
    await menuAction(page, 'File', /^New$/);
    await expect(card(page)).toBeVisible();
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    await expect(card(page)).toHaveCount(0);
    await page.getByRole('tab', { name: 'Canvas' }).click();
    await expect(card(page)).toBeVisible();
  });

  test('Open a .mmd file on the card opens a file', async ({ page }) => {
    await page.goto('/');
    await menuAction(page, 'File', /^New$/);
    const chooser = page.waitForEvent('filechooser');
    await card(page).getByRole('button', { name: 'Open a .mmd file' }).click();
    await (
      await chooser
    ).setFiles({ name: 'plain.mmd', mimeType: 'text/plain', buffer: Buffer.from(SIMPLE) });
    await expect(page.locator('.file-name')).toHaveText('plain.mmd');
    await expect(canvasNode(page, 'Orders DB')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  });

  test('Import infrastructure… on the card imports straight away', async ({ page }) => {
    await page.goto('/');
    await menuAction(page, 'File', /^New$/);
    const chooser = page.waitForEvent('filechooser');
    await card(page).getByRole('button', { name: 'Import infrastructure…' }).click();
    await (await chooser).setFiles(TERRAFORM);
    await expect(page.locator('.react-flow__node')).toHaveCount(5);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(card(page)).toHaveCount(0);
  });

  test('the picker shows six templates with a name, a description and a preview', async ({
    page,
  }) => {
    await page.goto('/');
    await menuAction(page, 'File', /^New$/);
    await card(page).getByRole('button', { name: 'Start from a template' }).click();
    const dialog = picker(page);
    await expect(dialog).toBeVisible();
    const cards = dialog.locator('.template-card');
    await expect(cards).toHaveCount(6);
    await expect(dialog.locator('.template-name')).toHaveText(TEMPLATE_NODES.map(([n]) => n));
    for (const description of await dialog.locator('.template-description').allTextContents())
      expect(description.length).toBeGreaterThan(20);
    const previews = dialog.locator('img.template-preview');
    await expect(previews).toHaveCount(6);
    for (const img of await previews.all()) {
      await expect(img).toHaveAttribute('src', /^data:image\/svg\+xml/);
      // Decoded: the SVG is a valid image.
      await expect
        .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
        .toBeGreaterThan(100);
    }
    // Cancel and Escape close it and leave the document alone.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page)).toBeVisible();
  });

  for (const [name, node, title] of TEMPLATE_NODES) {
    test(`picking "${name}" loads it as a new untitled document`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto('/');
      await menuAction(page, 'File', 'New from template…');
      await picker(page).locator('.template-card', { hasText: name }).click();
      await expect(picker(page)).toBeHidden();
      await expect(canvasNode(page, node).first()).toBeVisible();
      await expect(page.locator('.cm-content')).toContainText(title);
      await expect(page.locator('.cm-content')).toContainText('%% @pos');
      await expect(page.locator('.file-name')).toHaveText('untitled.mmd');
      // Nothing to save yet, so no unsaved dot.
      await expect(page).toHaveTitle(/^untitled\.mmd/);
      await expect(card(page)).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }

  test('the command palette opens the picker, and the real Mermaid renderer draws a template', async ({
    page,
  }) => {
    await page.goto('/');
    await page.keyboard.press('ControlOrMeta+K');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill('template');
    await expect(palette.getByRole('option').first()).toHaveText(/New from template…/);
    await page.keyboard.press('Enter');
    await expect(picker(page)).toBeVisible();
    await picker(page).locator('.template-card', { hasText: 'Homelab' }).click();
    await expect(canvasNode(page, 'Reverse proxy')).toBeVisible();
    await page.getByRole('tab', { name: 'Mermaid preview' }).click();
    await expect(page.locator('.preview svg').first()).toBeVisible();
    await expect(page.locator('.preview')).toContainText('Reverse proxy');
  });

  test('with unsaved changes it asks first; declining keeps the work', async ({ page }) => {
    await page.goto('/');
    await setEditorText(page, SIMPLE);
    await expect(page).toHaveTitle(/^• /);
    await menuAction(page, 'File', 'New from template…');
    let asked = '';
    page.once('dialog', (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await picker(page).locator('.template-card', { hasText: 'Data platform' }).click();
    await expect.poll(() => asked).toMatch(/^Discard unsaved changes to untitled\.mmd\?/);
    // Still asking which template: the picker stays, and the work is untouched.
    await expect(picker(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker(page)).toBeHidden();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(page.locator('.cm-content')).toContainText('Orders DB');

    // Accepting replaces it.
    await menuAction(page, 'File', 'New from template…');
    page.once('dialog', (d) => void d.accept());
    await picker(page).locator('.template-card', { hasText: 'Data platform' }).click();
    await expect(canvasNode(page, 'Data warehouse')).toBeVisible();
    await expect(page.locator('.cm-content')).not.toContainText('Orders DB');
  });

  test('a template never writes to the open file', async ({ page }) => {
    await page.goto('/');
    const open = page.waitForEvent('filechooser');
    await menuAction(page, 'File', 'Open…');
    await (
      await open
    ).setFiles({ name: 'plain.mmd', mimeType: 'text/plain', buffer: Buffer.from(SIMPLE) });
    await expect(page.locator('.file-name')).toHaveText('plain.mmd');
    // The file had no positions, so the layout it got counts as a change: confirm discarding it.
    page.once('dialog', (d) => void d.accept());
    await menuAction(page, 'File', 'New from template…');
    await picker(page).locator('.template-card', { hasText: 'Event-driven' }).click();
    await expect(canvasNode(page, 'Orders queue')).toBeVisible();
    await expect(page.locator('.file-name')).toHaveText('untitled.mmd');
    // Save has no file to write to any more: it downloads (or asks where to save).
    const download = page.waitForEvent('download');
    await page.keyboard.press('ControlOrMeta+S');
    expect((await download).suggestedFilename()).toBe('untitled.mmd');
  });

  test('the card and the picker follow right-to-left layouts', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('opsdraw:language', 'he'));
    await page.goto('/');
    await expect(page.locator('.app')).toHaveAttribute('dir', 'rtl');
    await page.locator('.appbar-start button').first().click();
    await page.getByRole('menuitem').first().click();
    await expect(card(page)).toBeVisible();
    await expect(card(page).getByRole('button').first()).toHaveText('התחלה מתבנית');
    await card(page).getByRole('button').first().click();
    const dialog = page.getByRole('dialog', { name: 'התחלה מתבנית' });
    await expect(dialog.locator('.template-card')).toHaveCount(6);
    // The first card sits at the right in a right-to-left grid.
    const first = (await dialog.locator('.template-card').nth(0).boundingBox())!;
    const second = (await dialog.locator('.template-card').nth(1).boundingBox())!;
    expect(first.x).toBeGreaterThan(second.x);
  });
});

test.describe('find in diagram', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
    });
  });

  // Wider than the canvas at 75 %, so "Orders queue" starts out of view.
  const FIND = `architecture-beta
  group vpc(cloud)[VPC]
  group far(cloud)[Far away]
  service web(server)[Web] in vpc
  service db(database)[Orders DB] in vpc
  service queue(server)[Orders queue] in far
  service cache(database)[מטמון הזמנות] in vpc
  web:R -[writes]-> L:db
  web:B -[enqueues]-> T:queue
  %% @pos vpc 40 40 520 260
  %% @pos web 40 60
  %% @pos db 280 60
  %% @pos cache 160 160
  %% @pos far 3400 1800 320 220
  %% @pos queue 100 80
`;

  async function openFind(page: Page) {
    await page.goto('/');
    await expect(page.locator('.cm-content')).toContainText('%% @pos api', SAMPLE_LAID_OUT);
    const chooser = page.waitForEvent('filechooser');
    await menuAction(page, 'File', 'Open…');
    await (
      await chooser
    ).setFiles({
      name: 'find.mmd',
      mimeType: 'text/plain',
      buffer: Buffer.from(FIND),
    });
    await expect(page.locator('.react-flow__node')).toHaveCount(6);
    await canvasSettled(page);
  }

  const findBox = (page: Page) => page.getByRole('search', { name: 'Find in diagram' });
  const labelField = (page: Page) =>
    page.locator('.inspector label', { hasText: 'Label' }).locator('input');

  test('Ctrl+F finds a node by label, cycles with Enter and keeps the selection on Escape', async ({
    page,
  }) => {
    await openFind(page);
    await expect(canvasNode(page, 'Orders queue')).not.toBeInViewport();
    await canvasNode(page, 'Web').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+F');
    const input = findBox(page).getByRole('searchbox', { name: 'Find in diagram' });
    await expect(input).toBeFocused();
    const status = findBox(page).getByRole('status');

    await page.keyboard.type('orders');
    await expect(status).toHaveText('2 matches');
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('1 of 2: Orders DB');
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'db');
    await expect(labelField(page)).toHaveValue('Orders DB');
    await expect(input).toBeFocused();

    // Enter again goes to the next match, which the view brings into sight.
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('2 of 2: Orders queue');
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'queue');
    await expect(labelField(page)).toHaveValue('Orders queue');
    await expect(canvasNode(page, 'Orders queue')).toBeInViewport({ ratio: 0.99 });
    // The zoom stays readable, once the 200 ms centring animation has finished.
    await expect.poll(() => canvasZoom(page)).toBeGreaterThanOrEqual(0.75 - 0.001);

    // Past the last it wraps; Shift+Enter goes back.
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('1 of 2: Orders DB');
    await page.keyboard.press('Shift+Enter');
    await expect(status).toHaveText('2 of 2: Orders queue');
    await holdsStill(canvasNode(page, 'Orders queue'));

    // Escape closes the box, keeps the selection, and gives the keyboard back to the canvas.
    await page.keyboard.press('Escape');
    await expect(findBox(page)).toHaveCount(0);
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'queue');
    await expect(page.locator('.canvas')).toBeFocused();

    // A find counts as moving the view: hiding a panel does not re-fit it away.
    await page.keyboard.press('ControlOrMeta+B');
    await page.waitForTimeout(300);
    await expect(canvasNode(page, 'Orders queue')).toBeInViewport();

    // Escape on the canvas then clears the selection, as usual.
    await page.keyboard.press('Escape');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);

    // Ctrl+F again shows the last search, selected for typing over.
    await page.keyboard.press('ControlOrMeta+F');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('orders');
    await page.keyboard.type('zzzq');
    await expect(status).toHaveText('No matches');
  });

  test('finds Hebrew labels and connection labels; an edge hit selects the edge', async ({
    page,
  }) => {
    await openFind(page);
    await canvasNode(page, 'Web').click();
    await page.keyboard.press('ControlOrMeta+F');
    const status = findBox(page).getByRole('status');
    await page.keyboard.type('הזמנות');
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('1 of 1: מטמון הזמנות');
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'cache');

    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('ENQUEUES');
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('1 of 1: enqueues (Web → Orders queue)');
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
    await expect(page.locator('.react-flow__edge.selected')).toHaveCount(1);
    await expect(page.locator('.inspector h2')).toHaveText('Connection');
    await expect(page.locator('.inspector input').first()).toHaveValue('enqueues');
  });

  test('Ctrl+F in the code editor opens its own search', async ({ page }) => {
    await openFind(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+F');
    await expect(page.locator('.cm-search')).toBeVisible();
    await expect(findBox(page)).toHaveCount(0);
  });

  test("the code editor's search stays open when the app re-renders or the theme changes", async ({
    page,
  }) => {
    await openFind(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+F');
    const panel = page.locator('.cm-search');
    await expect(panel).toBeVisible();
    // Selecting on the canvas re-renders the editor with new selection lines.
    await page.locator('.react-flow__node[data-id="web"]').click();
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'web');
    await expect(panel).toBeVisible();
    // A theme change reconfigures the editor.
    await page.getByRole('button', { name: 'Theme' }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(panel).toBeVisible();
  });

  test('View › Find… opens the box too', async ({ page }) => {
    await openFind(page);
    await menuAction(page, 'View', /^Find/);
    await expect(findBox(page).getByRole('searchbox')).toBeFocused();
    await findBox(page).getByRole('button', { name: 'Close' }).click();
    await expect(findBox(page)).toHaveCount(0);
  });

  test('Ctrl+K lists nodes and groups under "Go to"', async ({ page }) => {
    await openFind(page);
    await page.locator('.statusbar').click();
    await page.keyboard.press('ControlOrMeta+K');
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await page.keyboard.type('far away');
    await expect(dialog.locator('.command-group').first()).toHaveText('Go to');
    await expect(dialog.getByRole('option').first()).toHaveText('Far away');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.locator('.react-flow__node.selected')).toHaveAttribute('data-id', 'far');
    await expect(labelField(page)).toHaveValue('Far away');
    await expect(canvasNode(page, 'Far away').first()).toBeInViewport();
  });
});
