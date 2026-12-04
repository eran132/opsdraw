import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import { EditorView } from '@codemirror/view';
import type { TFunction } from 'i18next';
import {
  GENERIC_CATALOG,
  JUNCTION_SIZE,
  SERVICE_SIZE,
  catalogEntry,
  emptyDiagram,
  importIac,
  makeId,
  mapSourceLines,
  parseMermaid,
  renderDiagramSvg,
  renderIsometricSvg,
  repickMovedSides,
  serializeArchitecture,
  type ArchNode,
  type Diagram,
  type LayoutDirection,
  type ParseError,
} from '@opsdraw/core';
import {
  Canvas,
  GROUP_DEFAULT,
  type CanvasAction,
  type CanvasMenuActions,
  type LabelDraft,
  type PaletteItem,
  type RevealTarget,
  type Selection,
  sameSelection,
} from './Canvas';
import { FindBox } from './Find';
import type { FindHit } from './findMatch';
import { AboutDialog, ImportChoiceDialog, type ImportChoice } from './Dialogs';
import { EmptyCanvas, TemplateDialog } from './TemplatePicker';
import type { Template } from './templates/index';
import { StatusBar, type Notice } from './StatusBar';
import { Editor, selectLine } from './Editor';
import { Inspector } from './Inspector';
import { Palette, useIconTitle } from './Palette';
import { storage } from './storage';
import { Preview } from './Preview';
import { StageBoundary } from './StageBoundary';
import { resolveIcon, searchIcons } from './icons';
import { nodeProblems, parseProblems, type Problem } from './problems';
import { lintInBackground } from './lint';
import { NodeProblemsContext } from './nodes';
import { layoutDiagram } from './layout';
import { PackDialog } from './PackDialog';
import { LANGUAGES, chooseLanguage, isRtlLanguage } from './i18n';
import { AppBar, THEME_ICONS, type ExportKind } from './AppBar';
import { CommandPalette, type Command } from './CommandPalette';
import { shortcut } from './Menu';
import { UiIcon } from './Icon';
import { THEME_PREFERENCES, setThemePreference, useTheme } from './theme';
import {
  PANE_IDS,
  getPanes,
  isOpen,
  resetLayout,
  setAutoInspector,
  setEditorPosition,
  setFocusMode,
  setPaneOpen,
  togglePane,
  usePanes,
  type PaneId,
} from './panes';
import { FocusToggle, PANE_SHORTCUTS, PaneToggle, Workspace } from './Workspace';
import { desktopHandle, desktopLaunchFiles, isDesktop, onDesktopOpenFiles } from './desktop';
import {
  NoEmbeddedSourceError,
  canPickSaveLocation,
  download,
  openFile,
  pickFiles,
  readIfChanged,
  saveFile,
  svgToPngWithSource,
  type OpenedFile,
} from './file';
import {
  UNTITLED_KEY,
  clearDraft,
  formatAge,
  formatDraftTime,
  loadDraft,
  saveDraft,
  type Draft,
} from './drafts';
import { SAMPLE } from './sample';
import { sourceLine } from './edits';
import { ConnectDialog } from './ConnectDialog';
import { connectNodes, connectSourceBlock } from './connect';
import { NO_LINES, selectionLines } from './editorSync';

type Handle = OpenedFile['handle'];

/** Pause in typing before the canvas re-parses the text. */
const PARSE_DEBOUNCE_MS = 150;
/** Pause in typing before unsaved work is copied to the browser's storage. */
const DRAFT_DEBOUNCE_MS = 500;

export function App() {
  const { t, i18n } = useTranslation();
  const [text, setTextState] = useState(SAMPLE);
  const [diagram, setDiagram] = useState<Diagram>(() => parseMermaid(SAMPLE).diagram);
  const [errors, setErrors] = useState<ParseError[]>([]);
  /** The text `diagram` was parsed from, for the line numbers of its lint issues. */
  const [diagramSource, setDiagramSource] = useState(SAMPLE);
  const [isFlowchart, setIsFlowchart] = useState(false);
  const [fileName, setFileName] = useState(t('file.untitled'));
  const [savedText, setSavedText] = useState(SAMPLE);
  const [selection, setSelection] = useState<Selection>(null);
  const [fitKey, setFitKey] = useState(0);
  /** A label being edited in place on the canvas, which the inspector shows as it is typed. */
  const [labelDraft, setLabelDraft] = useState<LabelDraft | null>(null);
  const [wheelZoom, setWheelZoom] = useState(() => storage.get('wheel-mode') === 'zoom');
  function changeWheelMode(zoom: boolean) {
    setWheelZoom(zoom);
    storage.set('wheel-mode', zoom ? 'zoom' : 'pan');
  }
  const [view, setView] = useState<'canvas' | 'preview'>('canvas');
  const [packsOpen, setPacksOpen] = useState(false);
  const [diskVersion, setDiskVersion] = useState<OpenedFile | null>(null);
  /** The transient status-bar message, with an Undo button for destructive edits. */
  const [notice, setNotice] = useState<(Notice & { after?: string }) | null>(null);
  /** Asking whether an import replaces the document or opens as a new one. */
  const [importAsk, setImportAsk] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  /** The document came from, or was saved to, a file; its draft is then kept under that name. */
  const [named, setNamed] = useState(false);
  /** Save writes straight back to the file (File System Access API or the desktop app). */
  const [writable, setWritable] = useState(false);
  /** Text of the last download (Save without a file to write to), which then counts as saved. */
  const [downloaded, setDownloaded] = useState<string | null>(null);
  /** A stored draft the user has yet to recover or discard. */
  const [recovery, setRecovery] = useState<{ draft: Draft; differs: boolean } | null>(null);
  /** The unsaved text is safe in the browser's storage. */
  const [draftKept, setDraftKept] = useState(false);
  const [legend, setLegend] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  /** The node "Connect to…" is open for (D17). */
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  /** The auto layout that is running, if one is: its direction and how many nodes it places. */
  const [layingOut, setLayingOut] = useState<{
    direction: LayoutDirection;
    count: number;
  } | null>(null);
  const layoutRunning = useRef(false);
  /** Find in diagram (Ctrl+F): open, what was typed (kept for next time), and a re-focus counter. */
  const [find, setFind] = useState({ open: false, query: '', focus: 0 });
  /** Centres a node or connection on the canvas; set by the canvas. */
  const reveal = useRef<((target: RevealTarget) => void) | null>(null);
  /** Center of the visible canvas in diagram coordinates, when the canvas is shown. */
  const viewCenter = useRef<() => { x: number; y: number } | null>(() => null);
  const editorView = useRef<EditorView | null>(null);
  const handle = useRef<Handle>(undefined);
  const lastModified = useRef(0);
  const undo = useRef<string[]>([]);
  const redo = useRef<string[]>([]);
  const textRef = useRef(text);
  textRef.current = text;
  const dirty = text !== savedText;
  const draftKey = named ? fileName : UNTITLED_KEY;
  const draftTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Key of the draft this session wrote, until the text is saved or the document replaced. */
  const storedDraft = useRef<string | null>(null);
  /** Bumped when a pending draft write stops mattering, so a late result is ignored. */
  const draftWrite = useRef(0);
  /** Bumped when the document is replaced, so a draft offer still being read is dropped. */
  const offerGeneration = useRef(0);
  /**
   * The app's own layout of a file that came without positions. The document counts as changed
   * (saving writes the positions), but none of it is the user's work, so no draft is kept of it.
   */
  const autoLaid = useRef<string | null>(null);

  const parseTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Typed text the canvas has not caught up with yet. */
  const unparsed = useRef<string | null>(null);
  /** The text has parse errors, so the canvas shows its last valid version, read-only (D24). */
  const broken = useRef(false);

  /**
   * Text is the source of truth; the canvas follows the last version that parsed cleanly.
   * Returns that diagram when the text is a valid architecture diagram.
   */
  const parseNow = useCallback((next: string): Diagram | undefined => {
    clearTimeout(parseTimer.current);
    unparsed.current = null;
    const result = parseMermaid(next);
    setIsFlowchart(result.kind === 'flowchart');
    setErrors(result.errors);
    broken.current = result.kind !== 'flowchart' && result.errors.length > 0;
    if (result.kind !== 'architecture' || result.errors.length) return undefined;
    setDiagram(result.diagram);
    setDiagramSource(next);
    return result.diagram;
  }, []);

  const setText = useCallback(
    (next: string) => {
      setTextState(next);
      textRef.current = next;
      parseNow(next);
    },
    [parseNow],
  );

  /** Catches the canvas up with typing that is still waiting for the debounce. */
  const flushParse = useCallback(
    () => (unparsed.current === null ? undefined : parseNow(unparsed.current)),
    [parseNow],
  );

  /** Typing updates the text at once and re-parses after a short pause, so big files stay fast. */
  const onType = useCallback(
    (next: string) => {
      setTextState(next);
      textRef.current = next;
      unparsed.current = next;
      clearTimeout(parseTimer.current);
      parseTimer.current = setTimeout(() => parseNow(next), PARSE_DEBOUNCE_MS);
    },
    [parseNow],
  );

  useEffect(() => () => clearTimeout(parseTimer.current), []);

  // Problems (D27): the parse errors, or once the text parses, `opsdraw validate`'s lint issues.
  // Lint follows the debounced parse and runs in a worker, so typing never waits for it.
  const [lintIssues, setLintIssues] = useState<Problem[]>([]);
  useEffect(() => {
    if (errors.length || isFlowchart) return;
    let current = true;
    void lintInBackground(diagram, diagramSource).then((found) => {
      if (current && found) setLintIssues(found);
    });
    return () => {
      current = false;
    };
  }, [diagram, diagramSource, errors.length, isFlowchart]);
  const problems = useMemo(
    () => (isFlowchart ? [] : errors.length ? parseProblems(errors) : lintIssues),
    [isFlowchart, errors, lintIssues],
  );
  // The badges keep their identity while their messages stay the same, so the nodes don't
  // re-render on every parse.
  const badges = useMemo(() => nodeProblems(problems), [problems]);
  const badgesKey = JSON.stringify([...badges]);
  const nodeBadges = useMemo(() => badges, [badgesKey]);
  /** The canvas shows the last valid version while the text does not parse (D24). */
  const stale = errors.length > 0 && !isFlowchart;

  /** Makes the diagram the document, as one undo step; returns its text. */
  const applyDiagram = useCallback((d: Diagram): string => {
    // The diagram's text replaces whatever was typed, so a pending parse is moot.
    clearTimeout(parseTimer.current);
    unparsed.current = null;
    undo.current.push(textRef.current);
    redo.current = [];
    setDiagram(d);
    setErrors([]);
    broken.current = false;
    setIsFlowchart(false);
    const next = serializeArchitecture(d);
    setDiagramSource(next);
    setTextState(next);
    textRef.current = next;
    return next;
  }, []);

  const noticeId = useRef(0);
  /**
   * Shows a message in the status bar for a few seconds. With `after` (the text the change left)
   * it offers Undo, for as long as the document still is that text.
   */
  const flash = useCallback((text: string, after?: string) => {
    setNotice({ id: ++noticeId.current, text, undoable: after !== undefined, after });
  }, []);

  // Any later change to the document makes an Undo message stale: it would undo something else.
  useEffect(() => {
    setNotice((n) => (n?.after !== undefined && n.after !== text ? null : n));
  }, [text]);

  /** One step back (or forward) through the canvas edits. */
  const step = useCallback(
    (back: boolean) => {
      const from = back ? undo : redo;
      const to = back ? redo : undo;
      const prev = from.current.pop();
      if (prev === undefined) return;
      to.current.push(textRef.current);
      setText(prev);
    },
    [setText],
  );

  const diagramRef = useRef(diagram);
  diagramRef.current = diagram;
  /**
   * An edit made on the canvas or in the inspector. When it moved nodes (drag, align, nudge, group
   * resize), edges with a moved end get their sides re-picked, so lined-up nodes get a straight
   * edge, and routes that no longer fit are dropped.
   */
  /**
   * True, with a status message saying why, while the text does not parse: an edit would write
   * the last valid diagram back over what was typed. Typing still waiting for its parse counts.
   */
  const readOnlyNow = useCallback(() => {
    flushParse();
    if (broken.current) flash(t('problems.readOnly'));
    return broken.current;
  }, [flash, flushParse, t]);

  /** Opens "Connect to…" for a node, unless the canvas is read-only (D24). */
  const openConnect = useCallback(
    (id: string) => {
      if (!readOnlyNow()) setConnectFrom(id);
    },
    [readOnlyNow],
  );

  const editDiagram = useCallback(
    (d: Diagram, action?: CanvasAction) => {
      if (readOnlyNow()) return;
      const before = diagramRef.current;
      const next = repickMovedSides(before, d);
      const after = applyDiagram(next);
      // Deleting and pasting can take more than the user meant; say what happened, with Undo.
      const message = changeNotice(before, next, action, t);
      if (message) flash(message, after);
    },
    [applyDiagram, flash, readOnlyNow, t],
  );

  /**
   * Loads new content; diagrams without any positions get an automatic layout. Resolves to the
   * text as shown, which then carries the positions. `fromDisk` marks that layout as the app's
   * own, so no draft is kept of it (see autoLaid).
   */
  const loadText = useCallback(
    async (next: string, opts: { fit?: boolean; fromDisk?: boolean } = {}): Promise<string> => {
      const result = parseMermaid(next);
      autoLaid.current = null;
      setText(next);
      let shown = next;
      const unplaced =
        result.diagram.nodes.length > 0 && !Object.keys(result.diagram.layout).length;
      if (result.kind === 'architecture' && result.errors.length === 0 && unplaced) {
        const laid = await layoutDiagram(result.diagram);
        shown = serializeArchitecture(laid);
        if (opts.fromDisk) autoLaid.current = shown;
        applyDiagram(laid);
      }
      setSelection(null);
      if (opts.fit !== false) setFitKey((k) => k + 1);
      return shown;
    },
    [applyDiagram, setText],
  );

  // The bundled sample has no positions; lay it out once on start.
  useEffect(() => {
    void layoutDiagram(parseMermaid(SAMPLE).diagram).then((d) => {
      // The layout runs off the main thread; don't overwrite anything typed or opened meanwhile.
      if (textRef.current !== SAMPLE) return;
      const laid = serializeArchitecture(d);
      setSavedText(laid);
      setText(laid);
      setFitKey((k) => k + 1);
    });
  }, [setText]);

  useEffect(() => {
    document.title = `${dirty ? '• ' : ''}${fileName} — OpsDraw`;
  }, [dirty, fileName]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Unsaved work is copied to the browser's storage shortly after each change; the copy goes once
  // the text is saved, opened or reloaded from disk. A crash then loses half a second at most.
  useEffect(() => {
    clearTimeout(draftTimer.current);
    const stored = storedDraft.current;
    if (text === savedText || text === autoLaid.current) {
      draftWrite.current++;
      storedDraft.current = null;
      if (stored !== null) void clearDraft(stored);
      setDraftKept(false);
      return;
    }
    // Saved under a new name while an edit landed: the draft moves to the new key.
    if (stored !== null && stored !== draftKey) {
      storedDraft.current = null;
      void clearDraft(stored);
    }
    draftTimer.current = setTimeout(() => {
      const write = ++draftWrite.current;
      storedDraft.current = draftKey;
      void saveDraft({ key: draftKey, text, savedText, fileName, at: Date.now() }).then((ok) => {
        if (write === draftWrite.current) setDraftKept(ok);
      });
    }, DRAFT_DEBOUNCE_MS);
    return () => clearTimeout(draftTimer.current);
  }, [text, savedText, draftKey, fileName]);

  // Follow edits made to the open file by other tools (an editor, git, the MCP server).
  useEffect(() => {
    const timer = setInterval(async () => {
      if (!handle.current) return;
      try {
        const changed = await readIfChanged(handle.current, lastModified.current);
        if (!changed) return;
        lastModified.current = changed.lastModified;
        if (changed.text === textRef.current) return;
        if (textRef.current === savedTextRef.current) {
          setSavedText(changed.text);
          await loadText(changed.text, { fit: false, fromDisk: true });
        } else {
          setDiskVersion(changed);
        }
      } catch {
        // File moved or permission revoked; keep editing what we have.
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [loadText]);
  const savedTextRef = useRef(savedText);
  savedTextRef.current = savedText;

  /**
   * Forgets the draft this session kept of a document whose unsaved changes the user chose to
   * discard. A draft from an earlier session that was offered and left alone stays for next time.
   */
  const dropDraft = useCallback(async () => {
    clearTimeout(draftTimer.current);
    draftWrite.current++;
    const stored = storedDraft.current;
    storedDraft.current = null;
    setDraftKept(false);
    if (stored !== null) await clearDraft(stored);
  }, []);

  /** Withdraws the draft offer, because the document it was made for is being replaced. */
  const forgetOffer = useCallback(() => {
    offerGeneration.current++;
    setRecovery(null);
  }, []);

  /**
   * Offers a stored draft back when it holds work the document does not: neither the text as
   * shown nor, for a file, its contents (an auto layout may have added positions to those).
   */
  const offerDraft = useCallback(async (key: string, shown: string, onDisk?: string) => {
    const generation = ++offerGeneration.current;
    const draft = await loadDraft(key);
    // The document was replaced while the draft was being read; the offer is moot.
    if (generation !== offerGeneration.current) return;
    if (!draft || draft.text === shown || draft.text === onDisk) return;
    setRecovery({ draft, differs: onDisk !== undefined && draft.savedText !== onDisk });
  }, []);

  // Started without a file: the untitled document may hold unsaved work from last time. Offered
  // once, as the desktop effect below runs again whenever the language changes.
  const untitledOffered = useRef(false);
  const offerUntitledDraft = useCallback(() => {
    if (untitledOffered.current) return;
    untitledOffered.current = true;
    void offerDraft(UNTITLED_KEY, SAMPLE);
  }, [offerDraft]);

  useEffect(() => {
    if (!isDesktop) offerUntitledDraft();
  }, [offerUntitledDraft]);

  /** When the document first differed from its file, for the discard question. */
  const dirtySince = useRef<number | null>(null);
  useEffect(() => {
    if (!dirty) dirtySince.current = null;
    else dirtySince.current ??= Date.now();
  }, [dirty]);

  const fileNameRef = useRef(fileName);
  fileNameRef.current = fileName;
  /** Asks before unsaved changes are thrown away, naming the file and how old the changes are. */
  const askDiscard = useCallback(
    () =>
      confirm(
        t('file.discardConfirm', {
          name: fileNameRef.current,
          age: formatAge(dirtySince.current ?? Date.now(), i18n.language),
        }),
      ),
    [i18n.language, t],
  );
  const confirmDiscard = () => !dirty || askDiscard();

  async function doOpen() {
    if (!confirmDiscard()) return;
    let f: OpenedFile | null;
    try {
      f = await openFile();
    } catch (e) {
      if (!(e instanceof NoEmbeddedSourceError)) throw e;
      flash(t('file.noEmbeddedSource'));
      return;
    }
    if (!f) return;
    await showOpened(f);
  }

  /** Makes an opened file the document: title, dirty tracking and the on-disk poll follow it. */
  const showOpened = useCallback(
    async (f: OpenedFile) => {
      forgetOffer();
      // Unsaved changes are being replaced (the user confirmed), so their draft goes too.
      await dropDraft();
      handle.current = f.handle;
      lastModified.current = f.lastModified;
      setFileName(f.name);
      setNamed(true);
      setWritable(f.handle !== undefined);
      setSavedText(f.text);
      undo.current = [];
      const shown = await loadText(f.text, { fromDisk: true });
      void offerDraft(f.name, shown, f.text);
    },
    [dropDraft, forgetOffer, loadText, offerDraft],
  );

  // Desktop: open the file the app was launched with, and files opened while it runs (macOS).
  // Only the first of several files opens; the app shows one document at a time.
  useEffect(() => {
    if (!isDesktop) return;
    const openPath = async (paths: string[], running: boolean) => {
      const [path] = paths;
      if (!path) {
        if (!running) offerUntitledDraft();
        return;
      }
      // A file is the document now, so the untitled draft is not offered over it, even when this
      // effect runs again (language change, StrictMode) and launch_files comes back empty.
      untitledOffered.current = true;
      // Only a file opened while running can replace unsaved work; at launch there is none yet.
      const dirty = running && textRef.current !== savedTextRef.current;
      if (dirty && !askDiscard()) return;
      try {
        const h = desktopHandle(path);
        const file = await h.getFile();
        await showOpened({
          name: file.name,
          text: await file.text(),
          handle: h,
          lastModified: file.lastModified,
        });
      } catch (e) {
        console.error(`Could not open ${path}`, e);
      }
    };
    // Listen before asking, so a file arriving in between is not delivered twice (see lib.rs).
    const stop = onDesktopOpenFiles((paths) => void openPath(paths, true));
    void desktopLaunchFiles().then((paths) => openPath(paths, false));
    return stop;
  }, [askDiscard, offerUntitledDraft, showOpened]);

  async function doSave(as = false) {
    flushParse();
    const current = textRef.current;
    const res = await saveFile(current, fileName, as ? undefined : handle.current);
    if (!res) return;
    // The document gets a file of its own: a draft offered for the previous one no longer fits.
    if (res.handle && !named) forgetOffer();
    handle.current = res.handle;
    lastModified.current = res.lastModified;
    setFileName(res.name);
    if (res.handle) setNamed(true);
    setWritable(res.handle !== undefined);
    setSavedText(current);
    setDownloaded(res.handle ? null : current);
  }

  /** Save downloads a copy: no file to write back to, and no way to pick one. */
  const downloads = !writable && !canPickSaveLocation;

  /** Replaces the document with a new, untitled one holding `next` (nothing to save yet). */
  function newDocument(next: string) {
    forgetOffer();
    void dropDraft();
    handle.current = undefined;
    setFileName(t('file.untitled'));
    setNamed(false);
    setWritable(false);
    setSavedText(next);
    undo.current = [];
  }

  function doNew() {
    if (!confirmDiscard()) return;
    const blank = serializeArchitecture(emptyDiagram());
    newDocument(blank);
    setText(blank);
    setSelection(null);
  }

  /** A template opens as a new untitled document; it never writes to the open file. */
  function doNewFromTemplate(template: Template) {
    if (!confirmDiscard()) return;
    setTemplatesOpen(false);
    newDocument(template.text);
    setView('canvas');
    void loadText(template.text);
  }

  function recoverDraft() {
    if (!recovery) return;
    const { draft } = recovery;
    setRecovery(null);
    // Dirty on purpose: savedText still says what is on disk, so Save knows there is work to do.
    // The changes date from when the draft was written.
    dirtySince.current = Math.min(dirtySince.current ?? draft.at, draft.at);
    undo.current.push(textRef.current);
    redo.current = [];
    void loadText(draft.text);
  }

  function discardDraft() {
    if (!recovery) return;
    setRecovery(null);
    // Typing since the offer stored a fresh draft under the same key; that one stays.
    if (storedDraft.current !== recovery.draft.key) void clearDraft(recovery.draft.key);
  }

  /** Import replaces the diagram; with unsaved changes it asks first (replace or new document). */
  function doImportIac() {
    if (dirty) setImportAsk(true);
    else void runImport('replace');
  }

  async function runImport(choice: ImportChoice) {
    // Picked straight away, while the click that chose still counts as a user gesture.
    const files = await pickFiles('.tf,.tofu,.yaml,.yml,.json,.template,.ini,.nomad,.hcl', true);
    if (!files.length) return;
    const contents = await Promise.all(
      files.map(async (f) => ({ path: f.name, content: await f.text() })),
    );
    const { diagram: imported } = importIac(contents);
    const laid = await layoutDiagram(imported);
    const message = t('status.terraformImported', { count: imported.nodes.length });
    if (choice === 'new') {
      // A new untitled document, as File > New followed by the import; the old changes go.
      forgetOffer();
      await dropDraft();
      handle.current = undefined;
      setFileName(t('file.untitled'));
      setNamed(false);
      setWritable(false);
      setSavedText(serializeArchitecture(emptyDiagram()));
      applyDiagram(laid);
      undo.current = [];
      flash(message);
    } else {
      flash(message, applyDiagram(laid));
    }
    setSelection(null);
    setFitKey((k) => k + 1);
  }

  /**
   * Auto layout, which can take seconds on a large diagram. One runs at a time: a request while
   * one runs is ignored, not queued. Typing goes on meanwhile; if the text changes before the
   * layout finishes, its result is dropped rather than written over the newer edits.
   */
  async function doLayout(direction: LayoutDirection) {
    if (layoutRunning.current || readOnlyNow()) return;
    const current = flushParse() ?? diagram;
    const started = textRef.current;
    layoutRunning.current = true;
    // Groups are containers, not what the message counts.
    const count = current.nodes.filter((n) => n.kind !== 'group').length;
    setLayingOut({ direction, count });
    try {
      const laid = await layoutDiagram(current, direction);
      if (textRef.current !== started) {
        flash(t('status.layoutStale'));
        return;
      }
      flash(t('status.laidOut'), applyDiagram(laid));
      setFitKey((k) => k + 1);
    } catch (e) {
      flash(t('status.layoutFailed', { message: (e as Error)?.message ?? String(e) }));
    } finally {
      layoutRunning.current = false;
      setLayingOut(null);
    }
  }

  async function doConvert() {
    const result = parseMermaid(textRef.current);
    if (result.errors.length) return;
    applyDiagram(await layoutDiagram(result.diagram));
    setFitKey((k) => k + 1);
  }

  /**
   * Exports are drawn from the canvas geometry, so they match what you see (Mermaid's own
   * renderer ignores stored positions). Both formats embed the source and can be reopened.
   * The isometric exports are drawn from the same geometry, in 2.5D.
   */
  async function doExport(kind: ExportKind) {
    const iso = kind === 'iso-svg' || kind === 'iso-png';
    const asSvg = kind === 'svg' || kind === 'iso-svg';
    const base = fileName.replace(/\.(mmd|mermaid|md)$/i, '') + (iso ? '-iso' : '');
    const current = flushParse() ?? diagram;
    const options = {
      resolveIcon,
      theme: asSvg ? ('auto' as const) : ('light' as const),
      legend,
      legendTitle: t('toolbar.legend'),
    };
    const svg = iso ? renderIsometricSvg(current, options) : renderDiagramSvg(current, options);
    if (asSvg) download(new Blob([svg], { type: 'image/svg+xml' }), `${base}.svg`);
    else download(await svgToPngWithSource(svg, serializeArchitecture(current)), `${base}.png`);
  }

  const pickIcon = (icon: string) => {
    if (selection?.type !== 'node' || readOnlyNow()) return;
    const node = diagram.nodes.find((n) => n.id === selection.id);
    if (!node || node.kind === 'junction') return;
    applyDiagram({
      ...diagram,
      nodes: diagram.nodes.map((n) => (n.id === node.id ? { ...n, icon } : n)),
    });
  };

  /** Adds a node in the middle of the visible canvas and selects it. */
  function addNode(item: PaletteItem) {
    if (readOnlyNow()) return;
    const current = flushParse() ?? diagramRef.current;
    const id = makeId(
      item.kind === 'junction' ? 'junction' : item.label.toLowerCase(),
      current.nodes.map((n) => n.id),
    );
    const node: ArchNode = { id, kind: item.kind };
    if (item.kind !== 'junction') node.label = item.label;
    if (item.icon) node.icon = item.icon;
    const size =
      item.kind === 'group'
        ? GROUP_DEFAULT
        : item.kind === 'junction'
          ? JUNCTION_SIZE
          : SERVICE_SIZE;
    const center = viewCenter.current();
    const snap = (v: number) => Math.round(v / 8) * 8;
    const layout = center
      ? {
          ...current.layout,
          [id]: {
            x: snap(center.x - size.w / 2),
            y: snap(center.y - size.h / 2),
            ...(item.kind === 'group' ? { w: size.w, h: size.h } : {}),
          },
        }
      : current.layout;
    editDiagram({ ...current, nodes: [...current.nodes, node], layout });
    setSelection({ type: 'node', id });
  }

  const addIcon = (icon: string, label: string) => addNode({ kind: 'service', icon, label });

  /** The single node a palette click re-icons; with none, a click adds the tile's node. */
  const iconTarget =
    selection?.type === 'node' &&
    diagram.nodes.some((n) => n.id === selection.id && n.kind !== 'junction');
  const onTile = (item: PaletteItem) => {
    if (iconTarget && item.kind === 'service' && item.icon) pickIcon(item.icon);
    else addNode(item);
  };

  /** Shows a panel that is collapsed or hidden by focus mode. */
  const showPane = (id: PaneId) => {
    const s = getPanes();
    if (!isOpen(s.layout, id, s.narrow, s.autoInspector)) setPaneOpen(id, true);
  };

  /** Shows the code editor and selects a line in it. */
  const goToLine = (line: number) => {
    showPane('editor');
    // A panel that was hidden can take the focus once it is drawn.
    requestAnimationFrame(() => {
      if (editorView.current) selectLine(editorView.current, line);
    });
  };
  // Selection is linked both ways between the editor and the canvas (D22).
  // The lines are looked up again when the selection changes or the text is parsed, not on every
  // key: while typing, the editor carries its marks along with the text.
  const linesOfSelection = useMemo(
    () =>
      selection && !isFlowchart
        ? selectionLines(mapSourceLines(textRef.current), selection)
        : NO_LINES,
    // `diagram` and `errors` change on each parse, when `textRef` holds the parsed text.
    [selection, isFlowchart, diagram, errors],
  );
  const selectionKey = useMemo(() => JSON.stringify(selection), [selection]);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  /** Pans the canvas to an item when it is out of view; set by the canvas. */
  const ensureVisible = useRef<((s: Selection) => void) | null>(null);
  /** The cursor rests on a line: its item is selected as a click on the canvas would. */
  const onCursorLine = useCallback(
    (line: number) => {
      const d = flushParse() ?? diagramRef.current;
      const map = mapSourceLines(textRef.current);
      const item = map.at.get(line);
      // A line without an item leaves the selection alone.
      if (!item) return;
      let next: Selection;
      if (item.type === 'node') {
        if (!d.nodes.some((n) => n.id === item.id)) return;
        next = { type: 'node', id: item.id };
      } else {
        // While the text does not parse, the canvas shows older connections; their numbers differ.
        if (map.edges.length !== d.edges.length) return;
        next = { type: 'edge', index: item.index };
      }
      if (!sameSelection(next, selectionRef.current)) setSelection(next);
      // Once the canvas has drawn it.
      requestAnimationFrame(() => ensureVisible.current?.(next));
    },
    [flushParse],
  );

  /** What the canvas context menu does outside the canvas. */
  const menuActions: CanvasMenuActions = {
    add: () => setCommandsOpen(true),
    layout: (direction) => void doLayout(direction),
    layoutBusy: !!layingOut,
    reveal(target) {
      const line = sourceLine(textRef.current, target);
      if (line === null) return;
      showPane('editor');
      // A panel that was hidden can take the focus once it is drawn.
      requestAnimationFrame(() => {
        const view = editorView.current;
        if (!view || line > view.state.doc.lines) return;
        const { from, to } = view.state.doc.line(line);
        view.dispatch({
          selection: { anchor: from, head: to },
          effects: EditorView.scrollIntoView(from, { y: 'center' }),
        });
        view.focus();
      });
    },
    connect: openConnect,
    changeIcon() {
      showPane('inspector');
      requestAnimationFrame(() => {
        const field = document.querySelector<HTMLInputElement>('.inspector [data-field="icon"]');
        field?.focus();
        field?.select();
      });
    },
  };

  /** Selects a node or connection, as a click does, and brings it into view (Find, Go to). */
  const goTo = useCallback((target: RevealTarget) => {
    setView('canvas');
    setSelection(target);
    reveal.current?.(target);
  }, []);

  const openFind = useCallback(() => {
    setView('canvas');
    setCommandsOpen(false);
    setFind((f) => ({ ...f, open: true, focus: f.focus + 1 }));
  }, []);

  /** Escape: the box goes and the keyboard is back on the canvas, with what Find selected. */
  const closeFind = useCallback(() => {
    setFind((f) => ({ ...f, open: false }));
    document.querySelector<HTMLElement>('.canvas')?.focus({ preventScroll: true });
  }, []);

  const pickHit = useCallback(
    (hit: FindHit) =>
      goTo(hit.type === 'node' ? { type: 'node', id: hit.id } : { type: 'edge', index: hit.index }),
    [goTo],
  );

  // Narrow windows: the properties panel opens while something is selected (see panes.ts).
  useEffect(() => setAutoInspector(selection !== null), [selection]);

  const titleOf = useIconTitle();
  const addGroup = t('commands.groupAdd');
  const addCommand = (ref: string, keywords = ''): Command => ({
    id: `add:${ref}`,
    label: t('commands.addIcon', { name: titleOf(ref) }),
    group: addGroup,
    iconRef: ref,
    keywords: `add ${ref} ${keywords}`,
    run: () => addIcon(ref, titleOf(ref)),
  });

  const actions = t('commands.groupActions');
  const settings = t('commands.groupSettings');
  const viewGroup = t('panes.menu');
  const theme = useTheme();
  const panes = usePanes();

  // Say how to get out of focus mode when entering it.
  const focusStatus = t('panes.focusStatus');
  useEffect(() => {
    if (panes.layout.focus) flash(focusStatus);
    else setNotice((n) => (n?.text === focusStatus ? null : n));
  }, [panes.layout.focus, focusStatus, flash]);
  const commands: Command[] = [
    { id: 'new', label: t('toolbar.new'), group: actions, icon: 'file-plus', run: doNew },
    {
      id: 'new-template',
      label: t('toolbar.newFromTemplate'),
      group: actions,
      icon: 'layout-template',
      keywords: 'template starter example new',
      run: () => setTemplatesOpen(true),
    },
    {
      id: 'open',
      label: t('toolbar.open'),
      group: actions,
      icon: 'folder-open',
      shortcut: shortcut('Ctrl+O'),
      run: () => void doOpen(),
    },
    {
      id: 'save',
      label: downloads ? t('toolbar.download') : t('toolbar.save'),
      group: actions,
      icon: 'save',
      shortcut: shortcut('Ctrl+S'),
      run: () => void doSave(),
    },
    {
      id: 'save-as',
      label: t('toolbar.saveAs'),
      group: actions,
      icon: 'save-all',
      shortcut: shortcut('Ctrl+Shift+S'),
      run: () => void doSave(true),
    },
    {
      id: 'import-iac',
      label: t('toolbar.importIac'),
      group: actions,
      icon: 'import',
      keywords: 'terraform kubernetes compose cloudformation',
      run: doImportIac,
    },
    {
      id: 'export-svg',
      label: t('toolbar.exportSvg'),
      group: actions,
      icon: 'file-code',
      keywords: 'export svg',
      run: () => void doExport('svg'),
    },
    {
      id: 'export-png',
      label: t('toolbar.exportPng'),
      group: actions,
      icon: 'file-image',
      keywords: 'export png',
      run: () => void doExport('png'),
    },
    {
      id: 'export-iso-svg',
      label: t('toolbar.exportIsoSvg'),
      group: actions,
      icon: 'file-code',
      keywords: 'export isometric svg 3d 2.5d',
      run: () => void doExport('iso-svg'),
    },
    {
      id: 'export-iso-png',
      label: t('toolbar.exportIsoPng'),
      group: actions,
      icon: 'file-image',
      keywords: 'export isometric png 3d 2.5d',
      run: () => void doExport('iso-png'),
    },
    {
      id: 'legend',
      label: legend ? t('commands.legendOff') : t('commands.legendOn'),
      group: actions,
      icon: 'list',
      keywords: 'legend',
      run: () => setLegend(!legend),
    },
    ...(selection?.type === 'node' && !connectSourceBlock(diagram, selection.id)
      ? [
          {
            id: 'connect',
            label: t('keyboard.connectTo'),
            group: actions,
            icon: 'cable',
            keywords: 'connect link edge connection',
            run: () => openConnect(selection.id),
          },
        ]
      : []),
    {
      id: 'layout-right',
      label: t('toolbar.layoutRight'),
      group: actions,
      icon: 'arrow-right-from-line',
      keywords: 'auto layout',
      disabled: !!layingOut,
      run: () => void doLayout('RIGHT'),
    },
    {
      id: 'layout-down',
      label: t('toolbar.layoutDown'),
      group: actions,
      icon: 'arrow-down-from-line',
      keywords: 'auto layout',
      disabled: !!layingOut,
      run: () => void doLayout('DOWN'),
    },
    {
      id: 'find',
      label: t('find.label'),
      group: actions,
      icon: 'search',
      shortcut: shortcut('Ctrl+F'),
      keywords: 'find search go to node',
      run: openFind,
    },
    {
      id: 'view-canvas',
      label: t('commands.showView', { name: t('view.canvas') }),
      group: actions,
      icon: 'layout-grid',
      keywords: 'canvas',
      run: () => setView('canvas'),
    },
    {
      id: 'view-preview',
      label: t('commands.showView', { name: t('view.preview') }),
      group: actions,
      icon: 'scan-search',
      keywords: 'mermaid preview',
      run: () => setView('preview'),
    },
    ...PANE_IDS.map((id): Command => ({
      id: `toggle-${id}`,
      label: t(`panes.toggle.${id}`),
      group: viewGroup,
      icon: PANE_COMMAND_ICONS[id],
      shortcut: shortcut(PANE_SHORTCUTS[id]),
      keywords: 'panel pane show hide collapse layout',
      run: () => togglePane(id),
    })),
    {
      id: 'focus-canvas',
      label: panes.layout.focus ? t('panes.exitFocus') : t('panes.focus'),
      group: viewGroup,
      icon: panes.layout.focus ? 'minimize' : 'maximize',
      shortcut: panes.layout.focus ? 'Esc' : shortcut(PANE_SHORTCUTS.focus),
      keywords: 'focus zen fullscreen maximize canvas layout',
      run: () => setFocusMode(!panes.layout.focus),
    },
    {
      id: 'editor-beside',
      label: t('panes.editorBeside'),
      group: viewGroup,
      icon: 'columns-2',
      keywords: 'layout split horizontal side',
      run: () => setEditorPosition('beside'),
    },
    {
      id: 'editor-above',
      label: t('panes.editorAbove'),
      group: viewGroup,
      icon: 'rows-2',
      keywords: 'layout split vertical top',
      run: () => setEditorPosition('above'),
    },
    {
      id: 'reset-layout',
      label: t('panes.reset'),
      group: viewGroup,
      icon: 'rotate-ccw',
      keywords: 'layout panels sizes default',
      run: resetLayout,
    },
    {
      id: 'icon-packs',
      label: t('toolbar.iconPacks'),
      group: settings,
      icon: 'package',
      keywords: 'icon packs aws azure gcp',
      run: () => setPacksOpen(true),
    },
    {
      id: 'theme-toggle',
      label: t('commands.toggleTheme'),
      group: settings,
      icon: 'sun-moon',
      keywords: 'theme dark light mode',
      run: () => setThemePreference(theme.resolved === 'dark' ? 'light' : 'dark'),
    },
    ...THEME_PREFERENCES.map((pref): Command => ({
      id: `theme-${pref}`,
      label: `${t('theme.label')}: ${t(`theme.${pref}`)}`,
      group: settings,
      icon: THEME_ICONS[pref],
      keywords: `theme ${pref}`,
      run: () => setThemePreference(pref),
    })),
    ...LANGUAGES.map((l): Command => ({
      id: `lang-${l.code}`,
      label: `${t('toolbar.language')}: ${l.name}`,
      group: settings,
      icon: 'languages',
      keywords: `language ${l.code}`,
      run: () => chooseLanguage(l.code),
    })),
    ...GENERIC_CATALOG.flatMap((cat) => cat.icons.map((i) => addCommand(i.ref, i.title))),
  ];
  /** Icons outside the curated set are offered once the user types. */
  const searchCommands = useMemo(
    () => (query: string) =>
      searchIcons(query.replace(/^\s*add\s+/i, ''), 30, titleOf)
        .filter((hit) => !catalogEntry(hit.ref))
        .map((hit) => addCommand(hit.ref)),
    // addCommand only closes over t (through titleOf) and stable refs and setters.
    [titleOf],
  );
  /** Nodes and groups of the diagram, under "Go to", once the user types. */
  const goToGroup = t('commands.groupGoTo');
  const paletteExtra = useMemo(
    () => (query: string) => [
      ...diagram.nodes
        .filter((n) => n.kind !== 'junction')
        .map((n): Command => ({
          id: `goto:${n.id}`,
          label: n.label || n.id,
          group: goToGroup,
          ...(n.kind === 'group' ? { icon: 'group' } : { iconRef: n.icon ?? 'lucide:box' }),
          keywords: `${n.id} go to`,
          run: () => goTo({ type: 'node', id: n.id }),
        })),
      ...searchCommands(query),
    ],
    [diagram, goTo, goToGroup, searchCommands],
  );

  // Shortcuts. Undo/redo here covers canvas edits; the code editor keeps its own history.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape' && !mod && !e.defaultPrevented && getPanes().layout.focus) {
        // Menus and dialogs handle Escape themselves first.
        if (document.querySelector('dialog[open], [role=menu]')) return;
        e.preventDefault();
        setFocusMode(false);
        return;
      }
      if (!mod) return;
      const key = e.key.toLowerCase();
      const pane = paneShortcut(e);
      if (pane) {
        e.preventDefault();
        if (pane === 'focus') setFocusMode(!getPanes().layout.focus);
        else togglePane(pane);
      } else if (findKey(e)) {
        // Taken on the canvas, the palette and with nothing focused; the code editor keeps its own
        // search, and text fields elsewhere the browser's.
        const target = e.target as HTMLElement;
        if (e.defaultPrevented || target.closest('.cm-editor')) return;
        const own = target.closest('.canvas, .pane-palette, .find-box, .command-palette');
        if (!own && target !== document.body) return;
        e.preventDefault();
        openFind();
      } else if (key === 'k' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setCommandsOpen((open) => !open);
      } else if (key === 's') {
        e.preventDefault();
        void doSave(e.shiftKey);
      } else if (key === 'o') {
        e.preventDefault();
        void doOpen();
      } else if (key === 'z' || key === 'y') {
        const target = e.target as HTMLElement;
        if (target.closest('.cm-editor, input, textarea, select')) return;
        e.preventDefault();
        step(!(key === 'y' || e.shiftKey));
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  // Where the document stands: in its file (or the last download), unsaved but safe in the
  // browser, or just unsaved.
  let saveState = '';
  if (dirty) saveState = t(draftKept ? 'status.unsavedDraft' : 'status.unsaved');
  else if (writable) saveState = t('status.saved');
  else if (savedText === downloaded) saveState = t('status.downloaded', { name: fileName });

  return (
    // Direction and language live on the app root, not <html>, so the editor can be embedded.
    <div className="app" dir={isRtlLanguage(i18n.language) ? 'rtl' : 'ltr'} lang={i18n.language}>
      <AppBar
        wheelZoom={wheelZoom}
        onWheelZoom={changeWheelMode}
        fileName={fileName}
        dirty={dirty}
        legend={legend}
        onLegend={setLegend}
        onNew={doNew}
        onNewFromTemplate={() => setTemplatesOpen(true)}
        onOpen={() => void doOpen()}
        onSave={(as) => void doSave(as)}
        saveLabel={downloads ? t('toolbar.download') : t('toolbar.save')}
        onImportIac={doImportIac}
        onExport={(kind) => void doExport(kind)}
        onLayout={(direction) => void doLayout(direction)}
        layingOut={layingOut?.direction ?? null}
        onIconPacks={() => setPacksOpen(true)}
        onCommands={() => setCommandsOpen(true)}
        onFind={openFind}
        onAbout={() => setAboutOpen(true)}
      />

      {recovery && (
        <div className="banner">
          {/* An alert, so it is read out when it appears: it guards against losing work. */}
          <span role="alert">
            {t(recovery.differs ? 'file.draftDiffers' : 'file.draftRecover', {
              time: formatDraftTime(recovery.draft.at, i18n.language),
            })}
          </span>
          <button className="primary sm" onClick={recoverDraft}>
            {t('file.recover')}
          </button>
          <button className="sm" onClick={discardDraft}>
            {t('file.discard')}
          </button>
        </div>
      )}

      {/* One banner at a time: the disk notice waits until the draft question is answered. */}
      {diskVersion && !recovery && (
        <div className="banner">
          <span role="alert">{t('file.changedOnDisk')}</span>
          <button
            className="primary sm"
            onClick={() => {
              setSavedText(diskVersion.text);
              void loadText(diskVersion.text, { fit: false, fromDisk: true });
              setDiskVersion(null);
            }}
          >
            {t('file.reload')}
          </button>
          <button className="sm" onClick={() => setDiskVersion(null)}>
            {t('file.keepMine')}
          </button>
        </div>
      )}

      {/* One React Flow store for the canvas and the inspector (which measures nodes to align them). */}
      <ReactFlowProvider>
        <Workspace
          palette={<Palette onPick={onTile} reicons={iconTarget} />}
          editor={
            <Editor
              text={text}
              problems={problems}
              onChange={onType}
              onBlur={flushParse}
              isFlowchart={isFlowchart}
              onConvert={() => void doConvert()}
              viewRef={editorView}
              selectionLines={linesOfSelection}
              selectionKey={selectionKey}
              onCursorLine={onCursorLine}
            />
          }
          stage={
            <section className="stage">
              <div className="stage-bar">
                <span className="stage-bar-group tip-start">
                  <PaneToggle id="palette" />
                  <PaneToggle id="editor" />
                </span>
                <span className="stage-bar-divider" />
                <ViewTabs view={view} onView={setView} />
                {stale && (
                  <button
                    type="button"
                    className="sm stale-badge"
                    data-tooltip={t('problems.readOnly')}
                    onClick={() => goToLine(errors[0]!.line)}
                  >
                    <UiIcon name="circle-alert" size={14} />
                    <span className="stale-badge-text">
                      {t('problems.stale', { count: errors.length })}
                    </span>
                  </button>
                )}
                <span className="stage-bar-spacer" />
                <span className="stage-bar-group tip-end">
                  <FocusToggle />
                  <PaneToggle id="inspector" />
                </span>
              </div>
              <div className="stage-body" data-stale={stale || undefined}>
                <StageBoundary>
                  {/* The canvas stays mounted behind the preview, so switching keeps its view,
                      its selection and its React Flow state. */}
                  <NodeProblemsContext.Provider value={nodeBadges}>
                    <Canvas
                      wheelZoom={wheelZoom}
                      diagram={diagram}
                      onChange={editDiagram}
                      selection={selection}
                      onSelect={setSelection}
                      fitKey={fitKey}
                      onLabelDraft={setLabelDraft}
                      active={view === 'canvas'}
                      menuActions={menuActions}
                      readOnly={stale}
                      ensureVisibleRef={ensureVisible}
                      revealRef={reveal}
                    />
                  </NodeProblemsContext.Provider>
                  {view === 'canvas' && diagram.nodes.length === 0 && (
                    <EmptyCanvas
                      onTemplate={() => setTemplatesOpen(true)}
                      onImport={doImportIac}
                      onOpen={() => void doOpen()}
                    />
                  )}
                  {find.open && view === 'canvas' && (
                    <FindBox
                      diagram={diagram}
                      query={find.query}
                      onQuery={(query) => setFind((f) => ({ ...f, query }))}
                      onPick={pickHit}
                      onClose={closeFind}
                      focusKey={find.focus}
                    />
                  )}
                  {view === 'preview' && (
                    <Preview
                      text={text}
                      diagram={isFlowchart ? undefined : diagram}
                      onChange={editDiagram}
                    />
                  )}
                </StageBoundary>
              </div>
            </section>
          }
          inspector={
            <>
              {stale && <p className="inspector-lock">{t('problems.readOnly')}</p>}
              {/* Disabled while the canvas shows the last valid version (D24). */}
              <fieldset className="inspector-fieldset" disabled={stale}>
                <Inspector
                  diagram={diagram}
                  selection={selection}
                  onChange={editDiagram}
                  onSelect={setSelection}
                  labelDraft={labelDraft}
                  onConnect={openConnect}
                />
              </fieldset>
            </>
          }
        />
        <ViewCenter target={viewCenter} />
      </ReactFlowProvider>
      <StatusBar
        saveState={saveState}
        busy={layingOut ? t('status.layingOut', { count: layingOut.count }) : null}
        notice={notice}
        onUndo={() => {
          if (notice?.after === textRef.current) step(true);
        }}
        onExpire={(id) => setNotice((n) => (n?.id === id ? null : n))}
      />
      <PackDialog open={packsOpen} onClose={() => setPacksOpen(false)} />
      <ImportChoiceDialog
        open={importAsk}
        fileName={fileName}
        onChoose={(choice) => {
          setImportAsk(false);
          if (choice) void runImport(choice);
        }}
      />
      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
      <TemplateDialog
        open={templatesOpen}
        onChoose={(template) => {
          if (template) doNewFromTemplate(template);
          else setTemplatesOpen(false);
        }}
      />
      {commandsOpen && (
        <CommandPalette
          onClose={() => setCommandsOpen(false)}
          commands={commands}
          extra={paletteExtra}
        />
      )}
      {connectFrom && (
        <ConnectDialog
          diagram={diagram}
          from={connectFrom}
          onClose={() => setConnectFrom(null)}
          onPick={(to) => {
            const out = connectNodes(diagramRef.current, connectFrom, to);
            if (!out) return;
            editDiagram(out.diagram);
            setSelection({ type: 'edge', index: out.index });
          }}
        />
      )}
    </div>
  );
}

const labelOf = (n: ArchNode) => n.label || n.id;

/** The status message for an edit that removed (or pasted) more than one might expect, if any. */
function changeNotice(
  before: Diagram,
  after: Diagram,
  action: CanvasAction | undefined,
  t: TFunction,
): string | null {
  const beforeIds = new Set(before.nodes.map((n) => n.id));
  const afterIds = new Set(after.nodes.map((n) => n.id));
  const added = after.nodes.filter((n) => !beforeIds.has(n.id));
  const removed = before.nodes.filter((n) => !afterIds.has(n.id));
  /** "Deleted VPC", or "Deleted VPC and 2 more", naming the node the others were inside. */
  const named = (nodes: ArchNode[], one: 'undo.deleted' | 'undo.pasted') => {
    const ids = new Set(nodes.map((n) => n.id));
    const lead = nodes.find((n) => !n.parent || !ids.has(n.parent)) ?? nodes[0]!;
    return nodes.length === 1
      ? t(one, { name: labelOf(lead) })
      : t(`${one}More`, { name: labelOf(lead), n: nodes.length - 1 });
  };
  if (action === 'paste' && added.length) return named(added, 'undo.pasted');
  // A rename takes an id away and adds another; that is no deletion.
  if (removed.length && !added.length) return named(removed, 'undo.deleted');
  const goneEdges = before.edges.length - after.edges.length;
  if (!removed.length && !added.length && goneEdges > 0)
    return goneEdges === 1 ? t('undo.deletedEdge') : t('undo.deletedEdges', { n: goneEdges });
  return null;
}

const PANE_COMMAND_ICONS: Record<PaneId, string> = {
  palette: 'panel-left',
  editor: 'code-xml',
  inspector: 'panel-right',
};

/** Ctrl/⌘+F, also on keyboard layouts whose F key types another letter. */
function findKey(e: KeyboardEvent): boolean {
  if (e.shiftKey || e.altKey) return false;
  const key = e.key.toLowerCase();
  return key === 'f' || (!/^[a-z]$/.test(key) && e.code === 'KeyF');
}

/**
 * Layout shortcuts: Ctrl+B palette, Ctrl+\ code editor, Ctrl+. properties, Ctrl+Shift+F focus
 * mode. Matched on the physical key too, so they work in other keyboard layouts.
 */
function paneShortcut(e: KeyboardEvent): PaneId | 'focus' | null {
  if (e.altKey) return null;
  const key = e.key.toLowerCase();
  if (e.shiftKey)
    return key === 'f' || (!/^[a-z]$/.test(key) && e.code === 'KeyF') ? 'focus' : null;
  if (key === 'b' || (!/^[a-z]$/.test(key) && e.code === 'KeyB')) return 'palette';
  if (key === '\\' || e.code === 'Backslash') return 'editor';
  if (key === '.' || e.code === 'Period') return 'inspector';
  return null;
}

type View = 'canvas' | 'preview';
const VIEWS: View[] = ['canvas', 'preview'];

/** Canvas / Mermaid preview as a segmented control (APG tabs: arrows move and select). */
function ViewTabs({ view, onView }: { view: View; onView(v: View): void }) {
  const { t } = useTranslation();
  const refs = useRef<Record<View, HTMLButtonElement | null>>({ canvas: null, preview: null });
  const onKeyDown = (e: React.KeyboardEvent) => {
    const rtl = (e.currentTarget as HTMLElement).closest('[dir=rtl]') !== null;
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    const i = VIEWS.indexOf(view);
    let next: View | undefined;
    if (e.key === forward) next = VIEWS[(i + 1) % VIEWS.length];
    else if (e.key === back) next = VIEWS[(i - 1 + VIEWS.length) % VIEWS.length];
    else if (e.key === 'Home') next = VIEWS[0];
    else if (e.key === 'End') next = VIEWS[VIEWS.length - 1];
    if (!next) return;
    e.preventDefault();
    onView(next);
    refs.current[next]?.focus();
  };
  return (
    <div className="segmented tabs" role="tablist" aria-label={t('view.label')}>
      {VIEWS.map((v) => (
        <button
          key={v}
          ref={(el) => {
            refs.current[v] = el;
          }}
          role="tab"
          aria-selected={view === v}
          tabIndex={view === v ? 0 : -1}
          // Shown only while the stage is too narrow for the label (see .compact-tip).
          className="compact-tip"
          data-tooltip={t(v === 'canvas' ? 'view.canvas' : 'view.preview')}
          onClick={() => onView(v)}
          onKeyDown={onKeyDown}
        >
          <UiIcon name={v === 'canvas' ? 'layout-grid' : 'scan-search'} />
          <span className="tab-label">{t(v === 'canvas' ? 'view.canvas' : 'view.preview')}</span>
        </button>
      ))}
    </div>
  );
}

/** Lets the app place new nodes in the middle of what the canvas currently shows. */
function ViewCenter({
  target,
}: {
  target: React.RefObject<() => { x: number; y: number } | null>;
}) {
  const rf = useReactFlow();
  useEffect(() => {
    target.current = () => {
      const pane = document.querySelector('.canvas');
      if (!pane) return null;
      const r = pane.getBoundingClientRect();
      return rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    };
  }, [rf, target]);
  return null;
}
