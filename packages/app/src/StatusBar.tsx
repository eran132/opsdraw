import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from './Icon';

/** How long a transient message stays (paused while the pointer or focus is on it). */
export const NOTICE_MS = 6000;
/** Length of the fade at the end, matching .status-notice.leaving in the styles. */
const FADE_MS = 300;

export interface Notice {
  /** Changes for every message, so the same text shown twice restarts its timer. */
  id: number;
  text: string;
  /** Offers an Undo button that reverts the change the message is about. */
  undoable?: boolean;
}

interface Props {
  /** Where the document stands (Saved, Unsaved, ...); always shown. */
  saveState: string;
  /** Work in progress (an auto layout), shown with a spinner until it is done. */
  busy?: string | null;
  notice: Notice | null;
  onUndo(): void;
  /** The message timed out. */
  onExpire(id: number): void;
}

/**
 * The status bar: the save state, which stays, and one transient message at a time, which fades
 * after NOTICE_MS unless the pointer or the keyboard focus is on it.
 */
export function StatusBar({ saveState, busy, notice, onUndo, onExpire }: Props) {
  const { t } = useTranslation();
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [leaving, setLeaving] = useState(false);
  const id = notice?.id;
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  const pause = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setLeaving(false);
  };
  const start = () => {
    pause();
    if (id === undefined) return;
    timers.current = [
      setTimeout(() => setLeaving(true), NOTICE_MS - FADE_MS),
      setTimeout(() => onExpireRef.current(id), NOTICE_MS),
    ];
  };

  // A new message (id) restarts the timer; start and pause only read the id and refs.
  useEffect(() => {
    start();
    return pause;
  }, [id]);

  return (
    <footer className="statusbar">
      <span role="status" className="status-text">
        {saveState}
        {busy && (
          <span className="status-busy" data-testid="status-busy">
            {saveState && <span aria-hidden="true"> · </span>}
            <Spinner size={14} />
            {busy}
          </span>
        )}
        {notice && (
          <span
            key={notice.id}
            className={`status-notice${leaving ? ' leaving' : ''}`}
            onPointerEnter={pause}
            onPointerLeave={start}
            onFocus={pause}
            onBlur={start}
          >
            {saveState && <span aria-hidden="true"> · </span>}
            {notice.text}
            {notice.undoable && (
              <>
                <span aria-hidden="true"> · </span>
                <button type="button" className="link-button" onClick={onUndo}>
                  {t('status.undo')}
                </button>
              </>
            )}
          </span>
        )}
      </span>
    </footer>
  );
}
