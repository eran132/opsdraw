import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isValidId, removeNode, renameNode, type Diagram } from '@opsdraw/core';
import type { LabelDraft, Selection } from './Canvas';

import { MultiSelection } from './Alignment';
import { ColorPicker } from './ColorPicker';
import { duplicateSelection } from './clipboard';
import {
  ARROWS,
  ARROW_LABELS,
  arrowOf,
  groupChoices,
  moveToGroup,
  setArrow,
  type Arrow,
} from './edits';
import { Icon, UiIcon } from './Icon';
import { connectSourceBlock } from './connect';

interface Props {
  diagram: Diagram;
  selection: Selection;
  onChange(d: Diagram): void;
  onSelect(s: Selection): void;
  /** A label being edited in place on the canvas: the Label field follows it as it is typed. */
  labelDraft?: LabelDraft | null;
  /** Opens "Connect to…" for a node; without it the button is left out. */
  onConnect?(id: string): void;
}

export function Inspector({
  diagram,
  selection,
  onChange,
  onSelect,
  labelDraft,
  onConnect,
}: Props) {
  const { t } = useTranslation();
  /** The in-place edit's text when it is this node's or connection's label. */
  const draftFor = (type: 'node' | 'edge', id: string) =>
    labelDraft?.target.type === type && labelDraft.target.id === id ? labelDraft.value : undefined;

  if (selection?.type === 'nodes') {
    return (
      <MultiSelection
        diagram={diagram}
        ids={selection.ids}
        onChange={onChange}
        onSelect={onSelect}
      />
    );
  }

  if (selection?.type === 'edge') {
    const e = diagram.edges[selection.index];
    if (!e) return <Empty />;
    const arrow = arrowOf(e);
    const update = (patch: Partial<typeof e>) => {
      const edges = diagram.edges.map((x, i) => (i === selection.index ? { ...x, ...patch } : x));
      onChange({ ...diagram, edges });
    };
    return (
      <aside className="inspector">
        <h2>{t('inspector.edge')}</h2>
        <p className="muted inspector-subtitle" dir="ltr">
          {e.from} → {e.to}
        </p>
        <section className="inspector-section">
          <h3>{t('inspector.sectionGeneral')}</h3>
          <label>
            {t('inspector.label')}
            <input
              dir="auto"
              value={draftFor('edge', `e${selection.index}`) ?? e.label ?? ''}
              onChange={(ev) => update({ label: ev.target.value || undefined })}
            />
          </label>
          <label>
            {t('inspector.arrow')}
            <select
              value={arrow}
              onChange={(ev) =>
                onChange(setArrow(diagram, selection.index, ev.target.value as Arrow))
              }
            >
              {ARROWS.map((a) => (
                <option key={a} value={a}>
                  {t(ARROW_LABELS[a])}
                </option>
              ))}
            </select>
          </label>
        </section>
        <div className="inspector-actions">
          <button
            className="danger"
            onClick={() => {
              onChange({
                ...diagram,
                edges: diagram.edges.filter((_, i) => i !== selection.index),
              });
              onSelect(null);
            }}
          >
            <UiIcon name="trash-2" />
            {t('inspector.delete')}
          </button>
        </div>
      </aside>
    );
  }

  const node =
    selection?.type === 'node' ? diagram.nodes.find((n) => n.id === selection.id) : undefined;
  if (!node) return <Empty />;
  const groups = groupChoices(diagram, [node.id]);
  const update = (patch: Partial<typeof node>) =>
    onChange({
      ...diagram,
      nodes: diagram.nodes.map((n) => (n.id === node.id ? { ...n, ...patch } : n)),
    });

  return (
    <aside className="inspector">
      <h2>{t('inspector.title')}</h2>
      <section className="inspector-section">
        <h3>{t('inspector.sectionGeneral')}</h3>
        <IdField
          key={node.id}
          id={node.id}
          taken={diagram.nodes.map((n) => n.id)}
          onRename={(to) => {
            onChange(renameNode(diagram, node.id, to));
            onSelect({ type: 'node', id: to });
          }}
        />
        {node.kind !== 'junction' && (
          <label>
            {t('inspector.label')}
            <input
              dir="auto"
              value={draftFor('node', node.id) ?? node.label ?? ''}
              onChange={(e) => update({ label: e.target.value })}
            />
          </label>
        )}
        {node.kind !== 'junction' && (
          <label>
            {t('inspector.icon')}
            <span className="icon-field">
              <Icon refName={node.icon} size={24} />
              <input
                dir="ltr"
                data-field="icon"
                value={node.icon ?? ''}
                onChange={(e) => update({ icon: e.target.value.trim() || undefined })}
              />
            </span>
          </label>
        )}
        <label>
          {t('inspector.parent')}
          <select
            value={node.parent ?? ''}
            onChange={(e) => onChange(moveToGroup(diagram, [node.id], e.target.value || null))}
          >
            <option value="">{t('inspector.none')}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label || g.id}
              </option>
            ))}
          </select>
        </label>
      </section>
      {node.kind !== 'junction' && (
        <section className="inspector-section">
          <h3>{t('inspector.sectionAppearance')}</h3>
          <ColorPicker diagram={diagram} ids={[node.id]} onChange={onChange} />
        </section>
      )}
      <div className="inspector-actions">
        {onConnect && node.kind !== 'group' && <ConnectButton id={node.id} />}
        <DuplicateButton ids={[node.id]} />
        <button
          className="danger"
          onClick={() => {
            onChange(removeNode(diagram, node.id));
            onSelect(null);
          }}
        >
          <UiIcon name="trash-2" />
          {t('inspector.delete')}
        </button>
      </div>
    </aside>
  );

  /** The keyboard way to draw a connection (D17); disabled, with the reason, when it can't. */
  function ConnectButton({ id }: { id: string }) {
    const blocked = connectSourceBlock(diagram, id);
    return (
      <>
        <button
          disabled={!!blocked}
          aria-describedby={blocked ? 'inspector-connect-blocked' : undefined}
          onClick={() => onConnect?.(id)}
        >
          <UiIcon name="cable" />
          {t('keyboard.connectTo')}
        </button>
        {blocked && (
          <p id="inspector-connect-blocked" className="muted small">
            {t(`keyboard.blocked.${blocked}`)}
          </p>
        )}
      </>
    );
  }

  function DuplicateButton({ ids }: { ids: string[] }) {
    return (
      <button
        title={t('inspector.duplicateHint')}
        onClick={() => {
          const out = duplicateSelection(diagram, ids);
          onChange(out.diagram);
          onSelect(out.selection);
        }}
      >
        <UiIcon name="copy" />
        {t('inspector.duplicate')}
      </button>
    );
  }

  function Empty() {
    return (
      <aside className="inspector">
        <h2>{t('inspector.title')}</h2>
        <p className="muted">{t('inspector.empty')}</p>
      </aside>
    );
  }
}

/** Ids are renamed on blur/Enter so typing doesn't rewrite every reference per keystroke. */
function IdField({
  id,
  taken,
  onRename,
}: {
  id: string;
  taken: string[];
  onRename(to: string): void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(id);
  const error = !isValidId(value)
    ? t('inspector.invalidId')
    : value !== id && taken.includes(value)
      ? t('inspector.takenId')
      : '';
  const commit = () => {
    if (!error && value !== id) onRename(value);
    else setValue(id);
  };
  return (
    <label>
      {t('inspector.id')}
      <input
        dir="ltr"
        value={value}
        aria-invalid={!!error}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}
