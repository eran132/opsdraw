import { useEffect, useMemo, useRef } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { search } from '@codemirror/search';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useTheme } from './theme';
import { ProblemsAnnouncer, ProblemsPanel } from './ProblemsPanel';
import { fixEdit, type Problem } from './problems';
import { NO_LINES, selectionSync, showSelectionLines, type SyncLines } from './editorSync';

/** Stable, so a re-render doesn't reconfigure the editor (a new object each time would). */
const BASIC_SETUP = { foldGutter: false };

interface Props {
  text: string;
  /** Parse errors or lint issues of the text (see problems.ts). */
  problems: readonly Problem[];
  onChange(text: string): void;
  /** Leaving the editor; the app parses any text still waiting for the typing pause. */
  onBlur(): void;
  isFlowchart: boolean;
  onConvert(): void;
  /** Gets the CodeMirror view, for the app to select a line in it. */
  viewRef?: React.RefObject<EditorView | null>;
  /** Lines of the canvas selection, to mark (D22). */
  selectionLines?: SyncLines;
  /** Changes with the canvas selection; the marked line is then scrolled into view if needed. */
  selectionKey?: string;
  /** The user put the cursor on this 1-based line (debounced; not while typing). */
  onCursorLine?(line: number): void;
}

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '13px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)' },
});

/** Selects a line (1-based) in the editor, scrolls it into the middle and focuses the editor. */
export function selectLine(view: EditorView, line: number) {
  if (line < 1 || line > view.state.doc.lines) return;
  const { from, to } = view.state.doc.line(line);
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  });
  view.focus();
}

/**
 * Makes a problem's fix as an edit in the editor, so it lands in the editor's undo history like
 * typing (Ctrl+Z takes it back), and leaves the fixed text selected. False when the text has
 * moved on and the fix no longer applies.
 */
export function applyFix(view: EditorView, problem: Problem): boolean {
  if (!problem.fix) return false;
  const edit = fixEdit(view.state.doc.toString(), problem.fix);
  if (!edit) return false;
  view.dispatch({
    changes: edit,
    selection: { anchor: edit.from, head: edit.from + edit.insert.length },
    userEvent: 'input.fix',
    scrollIntoView: true,
  });
  view.focus();
  return true;
}

/** Problems as CodeMirror diagnostics: a gutter marker and a squiggle under the line's text. */
function diagnostics(view: EditorView, problems: readonly Problem[], t: TFunction): Diagnostic[] {
  const doc = view.state.doc;
  const out: Diagnostic[] = [];
  for (const p of problems) {
    if (p.line === undefined || p.line < 1 || p.line > doc.lines) continue;
    const line = doc.line(p.line);
    const indent = /^\s*/.exec(line.text)![0].length;
    const fix = p.fix;
    out.push({
      from: Math.min(line.from + indent, line.to),
      to: line.to,
      severity: p.severity,
      message: p.message,
      ...(p.code ? { source: p.code } : {}),
      ...(fix
        ? {
            actions: [
              {
                name: t('problems.fix', { icon: fix.to }),
                apply: (v: EditorView) => void applyFix(v, p),
              },
            ],
          }
        : {}),
    });
  }
  return out;
}

export function Editor({
  text,
  problems,
  onChange,
  onBlur,
  isFlowchart,
  onConvert,
  viewRef,
  selectionLines = NO_LINES,
  selectionKey = '',
  onCursorLine,
}: Props) {
  const { t } = useTranslation();
  const dark = useTheme().resolved === 'dark';
  const label = t('panes.name.editor');
  const view = useRef<EditorView | null>(null);
  const problemsRef = useRef(problems);
  problemsRef.current = problems;

  // Gutter markers and squiggles follow the problems. CodeMirror maps them through later typing
  // until the next parse replaces them.
  useEffect(() => {
    const v = view.current;
    if (v) v.dispatch(setDiagnostics(v.state, diagnostics(v, problems, t)));
  }, [problems, t]);

  const goTo = (p: Problem) => {
    if (view.current && p.line !== undefined) selectLine(view.current, p.line);
  };
  const fix = (p: Problem) => {
    if (view.current) applyFix(view.current, p);
  };

  const cursorLine = useRef(onCursorLine);
  cursorLine.current = onCursorLine;
  // The content attributes name the text field for screen readers. tabindex="0" changes nothing
  // for the keyboard (the field is contenteditable, so already a tab stop) but lets axe see that
  // the scroller around it holds focusable content (scrollable-region-focusable, D39).
  const extensions = useMemo(
    () => [
      // Part of the base config, not appended by Ctrl+F: a reconfigure (theme, file name) would
      // otherwise drop an appended search state and close the open search panel.
      search(),
      theme,
      EditorView.lineWrapping,
      lintGutter(),
      EditorView.contentAttributes.of({ 'aria-label': label, tabindex: '0' }),
      selectionSync((line) => cursorLine.current?.(line)),
    ],
    [label],
  );

  // Runs after CodeMirror has taken the new text, so the line numbers match its document.
  const shownKey = useRef<string | null>(null);
  useEffect(() => {
    if (!view.current) return;
    const reveal = shownKey.current !== selectionKey;
    shownKey.current = selectionKey;
    showSelectionLines(view.current, selectionLines, reveal);
  }, [selectionLines, selectionKey]);
  return (
    <section className="editor" aria-label="Mermaid">
      {/* Code is always left-to-right, even in RTL UI languages. */}
      <div className="editor-code" dir="ltr" onBlur={onBlur}>
        <CodeMirror
          value={text}
          onChange={onChange}
          height="100%"
          theme={dark ? 'dark' : 'light'}
          extensions={extensions}
          basicSetup={BASIC_SETUP}
          onCreateEditor={(v) => {
            view.current = v;
            if (viewRef) viewRef.current = v;
            v.dispatch(setDiagnostics(v.state, diagnostics(v, problemsRef.current, t)));
            showSelectionLines(v, selectionLines, false);
          }}
        />
      </div>
      {isFlowchart && (
        <div className="banner">
          <span>{t('editor.flowchartDetected')}</span>
          <button className="primary sm" onClick={onConvert}>
            {t('editor.convert')}
          </button>
        </div>
      )}
      {problems.length > 0 && !isFlowchart && (
        <ProblemsPanel problems={problems} onGoTo={goTo} onFix={fix} />
      )}
      <ProblemsAnnouncer problems={isFlowchart ? [] : problems} />
    </section>
  );
}
