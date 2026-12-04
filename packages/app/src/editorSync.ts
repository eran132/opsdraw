import {
  Decoration,
  EditorView,
  RangeSetBuilder,
  StateEffect,
  StateField,
  ViewPlugin,
  type DecorationSet,
  type Extension,
} from '@uiw/react-codemirror';
import type { Selection } from './Canvas';
import type { SourceMap } from '@opsdraw/core';

/**
 * Selection sync between the editor and the canvas (UX decision D22). The canvas selection marks
 * its items' statement lines and dims their `@pos`, `@style` and `@route` lines; moving the
 * cursor onto an item's line reports it, for the app to select it on the canvas.
 */

/** 1-based lines to mark: the selected items' statements, and their directives to dim. */
export interface SyncLines {
  statements: number[];
  directives: number[];
}

export const NO_LINES: SyncLines = { statements: [], directives: [] };

/** The lines of the selected items in the text, in order. */
export function selectionLines(map: SourceMap | null, selection: Selection): SyncLines {
  if (!map || !selection) return NO_LINES;
  const items =
    selection.type === 'edge'
      ? [map.edges[selection.index]]
      : (selection.type === 'node' ? [selection.id] : selection.ids).map((id) => map.nodes.get(id));
  const statements: number[] = [];
  const directives: number[] = [];
  for (const item of items) {
    if (!item) continue;
    statements.push(item.line);
    directives.push(...item.directives);
  }
  const byLine = (a: number, b: number) => a - b;
  return { statements: statements.sort(byLine), directives: directives.sort(byLine) };
}

const setLines = StateEffect.define<SyncLines>();

const statementMark = Decoration.line({
  class: 'cm-sync-selected',
  attributes: { 'data-sync': 'selected' },
});
const directiveMark = Decoration.line({
  class: 'cm-sync-directive',
  attributes: { 'data-sync': 'directive' },
});

const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setLines)) continue;
      const doc = tr.state.doc;
      const all = new Map<number, Decoration>();
      for (const n of e.value.directives) all.set(n, directiveMark);
      // A line that is both (it cannot be today) is shown as the statement.
      for (const n of e.value.statements) all.set(n, statementMark);
      const builder = new RangeSetBuilder<Decoration>();
      for (const n of [...all.keys()].sort((a, b) => a - b))
        if (n >= 1 && n <= doc.lines) builder.add(doc.line(n).from, doc.line(n).from, all.get(n)!);
      deco = builder.finish();
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * A bar at the start of the line tells the marks apart without color: thick and solid for the
 * selected statement, thin and dashed for its dimmed directives. Borders, unlike shadows, stay in
 * forced-colors mode. The padding keeps the text where it was (code is always left-to-right).
 */
const markTheme = EditorView.theme({
  // Above the active line's tint, which would otherwise hide the background of a marked line.
  '&.cm-editor .cm-line.cm-sync-selected': {
    borderLeft: '3px solid var(--accent)',
    paddingLeft: '3px',
    backgroundColor: 'color-mix(in oklch, var(--accent) 14%, transparent)',
  },
  '&.cm-editor .cm-line.cm-sync-directive': {
    borderLeft: '2px dashed var(--accent)',
    paddingLeft: '4px',
    opacity: '0.6',
  },
});

/** True when the line is drawn wholly inside the editor's scrolled area. */
function lineInView(view: EditorView, line: number): boolean {
  const block = view.lineBlockAt(view.state.doc.line(line).from);
  const box = view.scrollDOM.getBoundingClientRect();
  const top = view.documentTop + block.top;
  return top >= box.top && top + block.height <= box.bottom;
}

/**
 * Marks the lines. With `reveal`, the first statement is scrolled to the middle of the editor
 * when it is out of view and the editor does not have the focus; the cursor never moves.
 */
export function showSelectionLines(view: EditorView, lines: SyncLines, reveal: boolean) {
  const first = lines.statements[0];
  const scroll =
    reveal &&
    first !== undefined &&
    first <= view.state.doc.lines &&
    !view.hasFocus &&
    !lineInView(view, first);
  view.dispatch({
    effects: [
      setLines.of(lines),
      ...(scroll
        ? [EditorView.scrollIntoView(view.state.doc.line(first).from, { y: 'center' })]
        : []),
    ],
  });
}

/** Pause after the cursor stops before the canvas selection follows it. */
export const CURSOR_SYNC_MS = 120;

/**
 * The marks, and a report of the cursor's line after the user moves it (a click or a cursor key,
 * not typing nor a change from outside), once it rests for `CURSOR_SYNC_MS`. A selection that
 * spans lines reports nothing.
 */
export function selectionSync(onCursorLine: (line: number) => void): Extension {
  const listener = ViewPlugin.define((view) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return {
      update(u) {
        if (u.docChanged) {
          // Typing moves the cursor too; it must not select anything.
          clearTimeout(timer);
          return;
        }
        if (!u.selectionSet || !u.transactions.some((tr) => tr.isUserEvent('select'))) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const { doc, selection } = view.state;
          const line = doc.lineAt(selection.main.head).number;
          // A cursor or a selection within one line; select-all and the like pick nothing.
          if (doc.lineAt(selection.main.anchor).number === line) onCursorLine(line);
        }, CURSOR_SYNC_MS);
      },
      destroy() {
        clearTimeout(timer);
      },
    };
  });
  return [marks, markTheme, listener];
}
