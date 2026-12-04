import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import pkg from '../package.json';

/** Where the project lives; Help links point here. */
export const REPO_URL = 'https://github.com/eran132/opsdraw';
export const HELP_LINKS = {
  shortcuts: `${REPO_URL}#keyboard-shortcuts`,
  docs: `${REPO_URL}#readme`,
  issue: `${REPO_URL}/issues/new`,
};

/** A modal dialog, in the page only while `open`; Escape or a button closes it via `onClose`. */
export function Modal({
  onClose,
  labelId,
  className = 'dialog dialog-sm',
  children,
}: {
  onClose(): void;
  labelId: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} className={className} aria-labelledby={labelId} onClose={onClose}>
      {children}
    </dialog>
  );
}

export type ImportChoice = 'replace' | 'new';

/**
 * Asked before an import replaces a document with unsaved changes: replace its contents (an
 * undoable edit of this document) or open the import as a new, untitled document.
 */
export function ImportChoiceDialog({
  fileName,
  open,
  onChoose,
}: {
  fileName: string;
  open: boolean;
  onChoose(choice: ImportChoice | null): void;
}) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <Modal onClose={() => onChoose(null)} labelId="import-choice-title">
      <h2 id="import-choice-title">{t('importChoice.title')}</h2>
      <p dir="auto">{t('importChoice.message', { name: fileName })}</p>
      <div className="row end">
        <button onClick={() => onChoose(null)}>{t('importChoice.cancel')}</button>
        <button onClick={() => onChoose('new')}>{t('importChoice.openNew')}</button>
        <button className="primary" autoFocus onClick={() => onChoose('replace')}>
          {t('importChoice.replace')}
        </button>
      </div>
    </Modal>
  );
}

/** Help > About: version, license and the vendor notice that used to sit in the status bar. */
export function AboutDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <Modal onClose={onClose} labelId="about-title">
      <h2 id="about-title" className="about-title">
        <img src="./favicon.svg" alt="" width={24} height={24} />
        OpsDraw <span className="muted">{pkg.version}</span>
      </h2>
      <p>{t('app.tagline')}</p>
      <p className="muted" dir="auto">
        {t('help.license')}
      </p>
      <p>
        <a href={REPO_URL} target="_blank" rel="noreferrer noopener" dir="ltr">
          {REPO_URL.replace('https://', '')}
        </a>
      </p>
      <div className="row end">
        <button className="primary" autoFocus onClick={onClose}>
          {t('help.close')}
        </button>
      </div>
    </Modal>
  );
}
