import { useEffect, useMemo, useRef } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { useTranslation } from 'react-i18next';
import type { ParseError } from '@opsdraw/core';
import { useTheme } from './theme';
import { NO_LINES, selectionSync, showSelectionLines, type SyncLines } from './editorSync';

interface Props {
  text: string;
  errors: ParseError[];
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

export function Editor({
  text,
  errors,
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
  const cursorLine = useRef(onCursorLine);
  cursorLine.current = onCursorLine;
  // The content attributes name the text field for screen readers. tabindex="0" changes nothing
  // for the keyboard (the field is contenteditable, so already a tab stop) but lets axe see that
  // the scroller around it holds focusable content (scrollable-region-focusable, D39).
  const extensions = useMemo(
    () => [
      theme,
      EditorView.lineWrapping,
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
          basicSetup={{ foldGutter: false }}
          onCreateEditor={(created) => {
            view.current = created;
            if (viewRef) viewRef.current = created;
            showSelectionLines(created, selectionLines, false);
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
      {errors.length > 0 && !isFlowchart && (
        <div className="problems" role="status">
          <strong>{t('editor.errors', { count: errors.length })}</strong>
          <ul>
            {errors.slice(0, 20).map((e, i) => (
              <li key={i}>
                <span className="muted">{t('editor.line', { line: e.line })}</span>{' '}
                <span dir="ltr">{e.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
