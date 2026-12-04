import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from './Icon';
import { storage } from './storage';
import { countProblems, type Problem, type ProblemCategory } from './problems';

/** More rows than this are summed up; the gutter still marks every one. */
const MAX_ROWS = 200;
/** The count is read out once the text has been still for this long, not on every keystroke. */
const ANNOUNCE_DEBOUNCE_MS = 1000;
const OPEN_KEY = 'problems-open';

export const SEVERITY_ICONS: Record<Problem['severity'], string> = {
  error: 'circle-x',
  warning: 'triangle-alert',
  info: 'info',
};

const CATEGORIES: ProblemCategory[] = ['diagram', 'github'];

interface Props {
  problems: readonly Problem[];
  onGoTo(problem: Problem): void;
  onFix(problem: Problem): void;
}

/**
 * The Problems panel under the code editor (D27): parse errors, warnings and info, each a button
 * that jumps to its line, with a one-click fix where there is one. Grouped into Diagram and GitHub
 * (D29) when both have rows. The arrow keys move between rows, which are a single Tab stop.
 */
export function ProblemsPanel({ problems, onGoTo, onFix }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(() => storage.get(OPEN_KEY) !== 'false');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const shown = problems.slice(0, MAX_ROWS);
  const counts = countProblems(problems);
  const worst = counts.error ? 'error' : counts.warning ? 'warning' : 'info';
  const current = Math.min(active, shown.length - 1);
  const groups = CATEGORIES.map((category) => ({
    category,
    rows: shown.map((p, i) => ({ p, i })).filter(({ p }) => p.category === category),
  })).filter((g) => g.rows.length);

  const toggle = () => {
    storage.set(OPEN_KEY, String(!open));
    setOpen(!open);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    let next: number | undefined;
    if (e.key === 'ArrowDown') next = Math.min(current + 1, shown.length - 1);
    else if (e.key === 'ArrowUp') next = Math.max(current - 1, 0);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = shown.length - 1;
    if (next === undefined) return;
    e.preventDefault();
    setActive(next);
    list.current?.querySelector<HTMLElement>(`[data-row="${next}"]`)?.focus();
  };

  return (
    <section className="problems" data-worst={worst} aria-labelledby="problems-title">
      <button
        type="button"
        className="problems-header"
        aria-expanded={open}
        aria-controls="problems-list"
        onClick={toggle}
      >
        <UiIcon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
        <span id="problems-title">{t('problems.title')}</span>
        <span className="count-badge" data-severity={worst}>
          <span aria-hidden>{problems.length}</span>
          <span className="visually-hidden">{t('problems.count', { count: problems.length })}</span>
        </span>
        <span className="problems-summary" aria-hidden>
          {(['error', 'warning', 'info'] as const).map(
            (s) =>
              counts[s] > 0 && (
                <span key={s} className="problems-summary-item" data-severity={s}>
                  <UiIcon name={SEVERITY_ICONS[s]} size={12} />
                  {counts[s]}
                </span>
              ),
          )}
        </span>
      </button>
      {open && (
        <div id="problems-list" className="problems-list" ref={list} onKeyDown={onKeyDown}>
          {groups.map(({ category, rows }) => (
            <div key={category} role="group" aria-label={t(`problems.category.${category}`)}>
              {groups.length > 1 && (
                <div className="problems-category" aria-hidden>
                  {t(`problems.category.${category}`)}
                </div>
              )}
              <ul>
                {rows.map(({ p, i }) => (
                  <li key={i} className="problem" data-severity={p.severity}>
                    <button
                      type="button"
                      className="problem-go"
                      data-row={i}
                      tabIndex={i === current ? 0 : -1}
                      onFocus={() => setActive(i)}
                      // Diagram-wide issues have no line; they stay in the arrow-key order.
                      aria-disabled={p.line === undefined || undefined}
                      onClick={() => p.line !== undefined && onGoTo(p)}
                    >
                      <span className="problem-icon">
                        <UiIcon name={SEVERITY_ICONS[p.severity]} size={14} />
                      </span>
                      <span className="visually-hidden">
                        {t(`problems.severity.${p.severity}`)}:{' '}
                      </span>
                      <span className="problem-text">
                        {p.line !== undefined && (
                          <span className="problem-line">
                            {t('editor.line', { line: p.line })} ·{' '}
                          </span>
                        )}
                        <span dir="ltr">{p.message}</span>
                      </span>
                    </button>
                    {p.fix && (
                      <button
                        type="button"
                        className="sm problem-fix"
                        tabIndex={i === current ? 0 : -1}
                        onClick={() => onFix(p)}
                      >
                        <UiIcon name="wand-sparkles" size={12} />
                        <span dir="auto">{t('problems.fix', { icon: p.fix.to })}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {problems.length > shown.length && (
            <p className="problems-more muted">
              {t('problems.more', { count: problems.length - shown.length })}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * A polite live region that reads out the problem count once it has settled, and only when it
 * changed: typing a broken line does not announce every keystroke.
 */
export function ProblemsAnnouncer({ problems }: { problems: readonly Problem[] }) {
  const { t } = useTranslation();
  const counts = countProblems(problems);
  const summary = problems.length
    ? [
        t('problems.count', { count: problems.length }),
        ...(['error', 'warning', 'info'] as const)
          .filter((s) => counts[s])
          .map((s) => t(`problems.counts.${s}`, { count: counts[s] })),
      ].join(', ')
    : t('problems.none');
  const [said, setSaid] = useState('');
  // Nothing to announce on load: the count is on screen and the user has not changed anything.
  const last = useRef(summary);
  useEffect(() => {
    if (summary === last.current) return;
    const timer = setTimeout(() => {
      last.current = summary;
      setSaid(summary);
    }, ANNOUNCE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [summary]);
  return (
    <div className="visually-hidden" aria-live="polite" aria-atomic>
      {said}
    </div>
  );
}
