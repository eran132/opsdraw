import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Diagram } from '@opsdraw/core';
import { fuzzyScore } from './CommandPalette';
import { connectTargets } from './connect';
import { Icon, UiIcon } from './Icon';

interface Props {
  diagram: Diagram;
  /** The node the new connection starts from. */
  from: string;
  onPick(to: string): void;
  onClose(): void;
}

/**
 * "Connect to…" (D17): a searchable list of the other nodes; picking one connects the node to it.
 * The keyboard alternative to dragging from a handle (WCAG 2.5.7). Nodes that can't be connected
 * (groups, nodes with every side in use) stay in the list, disabled, with the reason. Built like
 * the command palette: a modal dialog with a combobox driving a listbox.
 */
export function ConnectDialog({ diagram, from, onPick, onClose }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const id = useId();
  const source = diagram.nodes.find((n) => n.id === from);
  const name = source ? source.label || source.id : from;

  useEffect(() => {
    const restore = document.activeElement as HTMLElement | null;
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    input.current?.focus();
    return () => restore?.focus?.({ preventScroll: true });
  }, []);

  const results = useMemo(() => {
    const all = connectTargets(diagram, from).map((target, order) => ({ target, order }));
    const q = query.trim();
    const scored = q
      ? all
          .map((r) => ({
            ...r,
            score: fuzzyScore(q, r.target.label, `${r.target.id} ${r.target.kind}`),
          }))
          .filter((r) => r.score > 0)
      : all.map((r) => ({ ...r, score: 0 }));
    // Nodes that can be picked first, then by match, then by label.
    return scored
      .sort(
        (a, b) =>
          Number(!!a.target.blocked) - Number(!!b.target.blocked) ||
          b.score - a.score ||
          a.target.label.localeCompare(b.target.label) ||
          a.order - b.order,
      )
      .map((r) => r.target);
  }, [diagram, from, query]);

  const current = Math.min(active, Math.max(results.length - 1, 0));

  useEffect(() => {
    list.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current, results]);

  const pick = (i: number) => {
    const target = results[i];
    if (!target || target.blocked) return;
    onClose();
    onPick(target.id);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const n = results.length;
    if (e.key === 'ArrowDown') setActive(n ? (current + 1) % n : 0);
    else if (e.key === 'ArrowUp') setActive(n ? (current - 1 + n) % n : 0);
    else if (e.key === 'PageDown') setActive(Math.min(current + 8, n - 1));
    else if (e.key === 'PageUp') setActive(Math.max(current - 8, 0));
    else if (e.key === 'Enter') pick(current);
    else return;
    e.preventDefault();
  };

  const title = t('keyboard.connectTitle', { name });
  return (
    <dialog
      ref={dialog}
      className="command-palette connect-dialog"
      aria-label={title}
      onClose={onClose}
      onMouseDown={(e) => {
        if (e.target === dialog.current) onClose();
      }}
    >
      <div className="command-input">
        <UiIcon name="cable" />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={results.length ? `${id}-opt-${current}` : undefined}
          aria-label={title}
          placeholder={t('keyboard.connectPlaceholder')}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <kbd>Esc</kbd>
      </div>
      <p className="command-group connect-title" dir="auto">
        {title}
      </p>
      <ul ref={list} id={`${id}-list`} role="listbox" aria-label={title}>
        {results.map((target, i) => {
          const node = diagram.nodes.find((n) => n.id === target.id);
          const reason = target.blocked ? t(`keyboard.blocked.${target.blocked}`) : '';
          return (
            <li
              key={target.id}
              id={`${id}-opt-${i}`}
              data-index={i}
              role="option"
              aria-selected={i === current}
              aria-disabled={target.blocked ? true : undefined}
              className="command-option"
              onMouseMove={() => i !== current && setActive(i)}
              onClick={() => pick(i)}
            >
              <span className="command-icon" aria-hidden="true">
                {node?.icon ? (
                  <Icon refName={node.icon} size={18} className="ui-icon" />
                ) : (
                  <UiIcon name={target.kind === 'group' ? 'square-dashed' : 'circle-dot'} />
                )}
              </span>
              <span className="command-label" dir="auto">
                {target.label}
                {target.label !== target.id && (
                  <span className="connect-id muted" dir="ltr">
                    {target.id}
                  </span>
                )}
              </span>
              {reason && <span className="connect-reason muted small">{reason}</span>}
            </li>
          );
        })}
      </ul>
      {results.length === 0 && <p className="command-empty muted">{t('keyboard.connectEmpty')}</p>}
      <p className="command-hint muted small">{t('keyboard.connectHint')}</p>
    </dialog>
  );
}
