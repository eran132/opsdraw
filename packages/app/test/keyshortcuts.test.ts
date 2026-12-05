import { describe, expect, it } from 'vitest';
import { PANE_SHORTCUTS, keyshortcuts } from '../src/Workspace';

const mod = /Mac|iPhone|iPad/.test(navigator.platform || '') ? 'Meta' : 'Control';

describe('keyshortcuts', () => {
  it('maps the pane shortcuts to aria-keyshortcuts key names', () => {
    expect(keyshortcuts(PANE_SHORTCUTS.palette)).toBe(`${mod}+B`);
    expect(keyshortcuts(PANE_SHORTCUTS.editor)).toBe(`${mod}+Backslash`);
    expect(keyshortcuts(PANE_SHORTCUTS.inspector)).toBe(`${mod}+Period`);
    expect(keyshortcuts(PANE_SHORTCUTS.focus)).toBe(`${mod}+Shift+F`);
  });

  it('replaces every backslash, not only the first', () => {
    expect(keyshortcuts('Ctrl+\\ \\')).toBe(`${mod}+Backslash Backslash`);
  });
});
