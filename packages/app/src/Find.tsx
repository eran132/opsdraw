import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Diagram } from '@opsdraw/core';
import { UiIcon } from './Icon';
import { shortcut } from './Menu';
import { findMatches, type FindHit } from './findMatch';

interface Props {
  diagram: Diagram;
  query: string;
  onQuery(query: string): void;
  /** Selects a match and centres the canvas on it. */
  onPick(hit: FindHit): void;
  /** Escape or the close button; the selection Find made stays. */
  onClose(): void;
  /** Changes when Ctrl+F is pressed again while the box is open, to focus it once more. */
  focusKey: number;
}

/**
 * Find in diagram (Ctrl/⌘+F, D23): a small search box over the canvas. Enter selects and centres
 * the first match, Enter again the next, Shift+Enter the previous; a polite live region reads out
 * "2 of 5: Orders DB" as it goes, and "No matches" when nothing matches.
 */
export function FindBox({ diagram, query, onQuery, onPick, onClose, focusKey }: Props) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const matches = useMemo(() => findMatches(diagram, query), [diagram, query]);
  /** The match last picked, or -1 before Enter is pressed for this query. */
  const [index, setIndex] = useState(-1);
  const current = index < matches.length ? index : -1;

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusKey]);

  const go = (step: 1 | -1) => {
    const n = matches.length;
    if (!n) return;
    const next = current < 0 ? (step > 0 ? 0 : n - 1) : (current + step + n) % n;
    setIndex(next);
    onPick(matches[next]!);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') go(e.shiftKey ? -1 : 1);
    else if (e.key === 'Escape') onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const hitName = (hit: FindHit) =>
    hit.type === 'edge'
      ? t('find.edgeHit', { label: hit.label, from: hit.from, to: hit.to })
      : hit.label;

  const hit = current >= 0 ? matches[current] : undefined;
  const count = !query.trim()
    ? ''
    : !matches.length
      ? t('find.none')
      : hit
        ? t('find.position', { n: current + 1, total: matches.length })
        : t('find.count', { count: matches.length });
  // Buttons keep the focus in the field, so Enter carries on from where a click left off.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

  return (
    <div className="find-box tip-end" role="search" aria-label={t('find.label')}>
      <UiIcon name="search" />
      <input
        ref={input}
        type="text"
        role="searchbox"
        aria-label={t('find.label')}
        aria-describedby={`${id}-count`}
        aria-keyshortcuts="Enter Shift+Enter Escape"
        placeholder={t('find.placeholder')}
        autoComplete="off"
        spellCheck={false}
        dir="auto"
        value={query}
        onChange={(e) => {
          onQuery(e.target.value);
          setIndex(-1);
        }}
        onKeyDown={onKeyDown}
      />
      <span
        id={`${id}-count`}
        className={`find-count${query.trim() && !matches.length ? ' find-none' : ''}`}
        role="status"
        aria-live="polite"
      >
        {count}
        {hit && (
          <span className="visually-hidden" dir="auto">
            : {hitName(hit)}
          </span>
        )}
      </span>
      <button
        type="button"
        className="ghost icon-button"
        aria-label={t('find.previous')}
        data-tooltip={`${t('find.previous')} (${shortcut('Shift+Enter')})`}
        disabled={!matches.length}
        onMouseDown={keepFocus}
        onClick={() => go(-1)}
      >
        <UiIcon name="chevron-up" />
      </button>
      <button
        type="button"
        className="ghost icon-button"
        aria-label={t('find.next')}
        data-tooltip={`${t('find.next')} (Enter)`}
        disabled={!matches.length}
        onMouseDown={keepFocus}
        onClick={() => go(1)}
      >
        <UiIcon name="chevron-down" />
      </button>
      <button
        type="button"
        className="ghost icon-button"
        aria-label={t('find.close')}
        data-tooltip={`${t('find.close')} (Esc)`}
        onClick={onClose}
      >
        <UiIcon name="x" />
      </button>
    </div>
  );
}
