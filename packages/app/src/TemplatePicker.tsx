import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { parseMermaid, renderDiagramSvg } from '@opsdraw/core';
import { Modal } from './Dialogs';
import { UiIcon } from './Icon';
import { resolveIcon } from './icons';
import { shortcut } from './Menu';
import { useTheme } from './theme';
import { TEMPLATES, type Template } from './templates/index';

/** A template drawn as an image, the way it exports, for the picker's thumbnails. */
function thumbnail(template: Template, theme: 'light' | 'dark'): string {
  const svg = renderDiagramSvg(parseMermaid(template.text).diagram, {
    resolveIcon,
    theme,
    embedSource: false,
  });
  // An <img> never runs anything inside the SVG.
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** File › New from template…: the six starter diagrams with a name, a line and a preview. */
export function TemplateDialog({
  open,
  onChoose,
}: {
  open: boolean;
  onChoose(template: Template | null): void;
}) {
  const { t } = useTranslation();
  const theme = useTheme().resolved;
  const previews = useMemo(
    () => (open ? TEMPLATES.map((tpl) => thumbnail(tpl, theme)) : []),
    [open, theme],
  );
  if (!open) return null;
  return (
    <Modal
      onClose={() => onChoose(null)}
      labelId="template-title"
      className="dialog dialog-lg template-dialog"
    >
      <h2 id="template-title">{t('templates.title')}</h2>
      <p className="muted">{t('templates.intro')}</p>
      <ul className="template-grid">
        {TEMPLATES.map((tpl, i) => (
          <li key={tpl.id}>
            <button
              className="template-card"
              data-template={tpl.id}
              autoFocus={i === 0}
              onClick={() => onChoose(tpl)}
            >
              <img src={previews[i]} alt="" className="template-preview" draggable={false} />
              <span className="template-name">{t(`templates.items.${tpl.id}.name`)}</span>
              <span className="template-description">
                {t(`templates.items.${tpl.id}.description`)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="row end">
        <button onClick={() => onChoose(null)}>{t('templates.cancel')}</button>
      </div>
    </Modal>
  );
}

/**
 * What an empty canvas shows (UX-DECISIONS D9): one primary way to start, two others, and how to
 * add a first node by hand. It sits over the canvas without blocking it.
 */
export function EmptyCanvas({
  onTemplate,
  onImport,
  onOpen,
}: {
  onTemplate(): void;
  onImport(): void;
  onOpen(): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="empty-canvas">
      <section className="empty-card" aria-labelledby="empty-canvas-title">
        <h2 id="empty-canvas-title">{t('emptyCanvas.title')}</h2>
        <p className="muted">{t('emptyCanvas.message')}</p>
        <button className="primary" onClick={onTemplate}>
          <UiIcon name="layout-template" />
          {t('emptyCanvas.template')}
        </button>
        <div className="empty-card-secondary">
          <button onClick={onImport}>
            <UiIcon name="import" />
            {t('toolbar.importIac')}
          </button>
          <button onClick={onOpen}>
            <UiIcon name="folder-open" />
            {t('emptyCanvas.open')}
          </button>
        </div>
        <p className="empty-card-hint muted">
          {t('emptyCanvas.hint', { shortcut: shortcut('Ctrl+K') })}
        </p>
      </section>
    </div>
  );
}
