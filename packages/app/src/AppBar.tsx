import { useTranslation } from 'react-i18next';
import type { LayoutDirection } from '@opsdraw/core';
import { LANGUAGES, chooseLanguage } from './i18n';
import { Spinner, UiIcon } from './Icon';
import { IS_MAC, MenuButton, shortcut } from './Menu';
import { THEME_PREFERENCES, setThemePreference, useTheme } from './theme';
import {
  PANE_IDS,
  isOpen,
  resetLayout,
  setEditorPosition,
  setFocusMode,
  togglePane,
  usePanes,
} from './panes';
import { PANE_SHORTCUTS } from './Workspace';
import { HELP_LINKS } from './Dialogs';

export const THEME_ICONS = { light: 'sun', dark: 'moon', system: 'monitor' } as const;

/** What an export writes: the 2D view or the isometric one, as SVG or PNG. */
export type ExportKind = 'svg' | 'png' | 'iso-svg' | 'iso-png';

interface Props {
  wheelZoom: boolean;
  onWheelZoom(zoom: boolean): void;
  fileName: string;
  dirty: boolean;
  legend: boolean;
  onLegend(on: boolean): void;
  onNew(): void;
  onNewFromTemplate(): void;
  onOpen(): void;
  onSave(as: boolean): void;
  /** "Save", or "Download .mmd" when saving can only download a copy. */
  saveLabel: string;
  onImportIac(): void;
  onExport(kind: ExportKind): void;
  onLayout(direction: LayoutDirection): void;
  /** The direction of the auto layout that is running; both buttons wait while one runs. */
  layingOut?: LayoutDirection | null;
  onIconPacks(): void;
  onCommands(): void;
  onFind(): void;
  onAbout(): void;
}

/** Opens a help page in a new tab, without giving it a handle on the app. */
const openPage = (url: string) => void window.open(url, '_blank', 'noopener,noreferrer');

/** The app bar: brand and file name, File, Export, View and Help menus, layout, and settings. */
export function AppBar(p: Props) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const { layout, narrow, autoInspector } = usePanes();
  return (
    <header className="appbar">
      <div className="appbar-start">
        <span className="brand" title={t('app.tagline')}>
          <img src="./favicon.svg" alt="" width={20} height={20} />
          <strong>OpsDraw</strong>
        </span>
        <span className="appbar-divider" />
        <MenuButton
          label={t('toolbar.file')}
          entries={[
            { id: 'new', label: t('toolbar.new'), icon: 'file-plus', onSelect: p.onNew },
            {
              id: 'new-template',
              label: t('toolbar.newFromTemplate'),
              icon: 'layout-template',
              onSelect: p.onNewFromTemplate,
            },
            {
              id: 'open',
              label: t('toolbar.open'),
              icon: 'folder-open',
              shortcut: shortcut('Ctrl+O'),
              onSelect: p.onOpen,
            },
            {
              id: 'save',
              label: p.saveLabel,
              icon: 'save',
              shortcut: shortcut('Ctrl+S'),
              onSelect: () => p.onSave(false),
            },
            {
              id: 'save-as',
              label: t('toolbar.saveAs'),
              icon: 'save-all',
              shortcut: shortcut('Ctrl+Shift+S'),
              onSelect: () => p.onSave(true),
            },
            { type: 'separator', id: 'sep' },
            {
              id: 'import-iac',
              label: t('toolbar.importIac'),
              icon: 'import',
              onSelect: p.onImportIac,
            },
          ]}
        />
        <MenuButton
          label={t('toolbar.export')}
          entries={[
            {
              id: 'svg',
              label: t('toolbar.exportSvg'),
              icon: 'file-code',
              onSelect: () => p.onExport('svg'),
            },
            {
              id: 'png',
              label: t('toolbar.exportPng'),
              icon: 'file-image',
              onSelect: () => p.onExport('png'),
            },
            {
              id: 'iso-svg',
              label: t('toolbar.exportIsoSvg'),
              icon: 'file-code',
              onSelect: () => p.onExport('iso-svg'),
            },
            {
              id: 'iso-png',
              label: t('toolbar.exportIsoPng'),
              icon: 'file-image',
              onSelect: () => p.onExport('iso-png'),
            },
            { type: 'separator', id: 'sep' },
            {
              type: 'checkbox',
              id: 'legend',
              label: t('toolbar.legend'),
              hint: t('toolbar.legendHint'),
              checked: p.legend,
              onSelect: () => p.onLegend(!p.legend),
            },
          ]}
        />
        <MenuButton
          label={t('panes.menu')}
          entries={[
            {
              id: 'find',
              label: t('find.menu'),
              icon: 'search',
              shortcut: shortcut('Ctrl+F'),
              onSelect: p.onFind,
            },
            { type: 'separator', id: 'sep-find' },
            ...PANE_IDS.map((id) => ({
              type: 'checkbox' as const,
              id,
              label: t(`panes.name.${id}`),
              shortcut: shortcut(PANE_SHORTCUTS[id]),
              checked: isOpen(layout, id, narrow, autoInspector),
              onSelect: () => togglePane(id),
            })),
            { type: 'separator', id: 'sep-position' },
            {
              type: 'radio',
              id: 'editor-beside',
              label: t('panes.editorBeside'),
              icon: 'columns-2',
              checked: layout.editorPosition === 'beside',
              onSelect: () => setEditorPosition('beside'),
            },
            {
              type: 'radio',
              id: 'editor-above',
              label: t('panes.editorAbove'),
              icon: 'rows-2',
              checked: layout.editorPosition === 'above',
              onSelect: () => setEditorPosition('above'),
            },
            { type: 'separator', id: 'sep-wheel' },
            {
              type: 'radio',
              id: 'wheel-pan',
              label: t('panes.wheelPan'),
              checked: !p.wheelZoom,
              onSelect: () => p.onWheelZoom(false),
            },
            {
              type: 'radio',
              id: 'wheel-zoom',
              label: t('panes.wheelZoom'),
              checked: p.wheelZoom,
              onSelect: () => p.onWheelZoom(true),
            },
            { type: 'separator', id: 'sep-focus' },
            {
              type: 'checkbox',
              id: 'focus',
              label: t('panes.focus'),
              shortcut: shortcut(PANE_SHORTCUTS.focus),
              checked: layout.focus,
              onSelect: () => setFocusMode(!layout.focus),
            },
            {
              id: 'reset-layout',
              label: t('panes.reset'),
              icon: 'rotate-ccw',
              onSelect: resetLayout,
            },
          ]}
        />
        <MenuButton
          label={t('help.menu')}
          entries={[
            {
              id: 'shortcuts',
              label: t('help.shortcuts'),
              icon: 'keyboard',
              onSelect: () => openPage(HELP_LINKS.shortcuts),
            },
            {
              id: 'docs',
              label: t('help.docs'),
              icon: 'book-open',
              onSelect: () => openPage(HELP_LINKS.docs),
            },
            {
              id: 'issue',
              label: t('help.issue'),
              icon: 'bug',
              onSelect: () => openPage(HELP_LINKS.issue),
            },
            { type: 'separator', id: 'sep' },
            { id: 'about', label: t('help.about'), icon: 'info', onSelect: p.onAbout },
          ]}
        />
        <span className="appbar-divider" />
        <div className="segmented" role="group" aria-label={t('toolbar.autoLayout')}>
          {(
            [
              ['RIGHT', 'toolbar.layoutRight', 'arrow-right-from-line'],
              ['DOWN', 'toolbar.layoutDown', 'arrow-down-from-line'],
            ] as const
          ).map(([direction, label, icon]) => (
            <button
              key={direction}
              type="button"
              className="icon-button"
              aria-label={t(label)}
              data-tooltip={t(label)}
              // aria-disabled, not disabled, so a keyboard user's focus stays on the button.
              aria-disabled={p.layingOut ? true : undefined}
              aria-busy={p.layingOut === direction || undefined}
              // A click while a layout runs is ignored (App drops it too).
              onClick={() => p.onLayout(direction)}
            >
              {p.layingOut === direction ? <Spinner /> : <UiIcon name={icon} />}
            </button>
          ))}
        </div>
      </div>

      <div className="appbar-center">
        <span className="file-name" dir="auto" title={p.fileName}>
          {p.fileName}
        </span>
        {p.dirty && (
          <span
            className="dirty-dot"
            role="img"
            aria-label={t('file.unsaved')}
            title={t('file.unsaved')}
          />
        )}
      </div>

      <div className="appbar-end">
        <button
          type="button"
          // The tooltip shows only while the label is hidden (see .compact-tip).
          className="command-trigger compact-tip"
          // The name holds every word on the button, the shortcut included, so speech input
          // users can say what they see (WCAG 2.5.3, axe label-content-name-mismatch, D39). The
          // space before <kbd> keeps the visible words apart for that check.
          aria-label={`${t('commands.open')} ${shortcut('Ctrl+K')}`}
          aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
          data-tooltip={`${t('commands.open')} (${shortcut('Ctrl+K')})`}
          onClick={p.onCommands}
        >
          <UiIcon name="search" />
          <span className="command-trigger-label">{t('commands.open')}</span>{' '}
          <kbd dir="ltr">{shortcut('Ctrl+K')}</kbd>
        </button>
        <button
          type="button"
          className="ghost icon-button"
          aria-label={t('toolbar.iconPacks')}
          data-tooltip={t('toolbar.iconPacks')}
          onClick={p.onIconPacks}
        >
          <UiIcon name="package" />
        </button>
        <span className="select-wrap">
          <UiIcon name="languages" />
          <select
            aria-label={t('toolbar.language')}
            value={i18n.language}
            onChange={(e) => chooseLanguage(e.target.value)}
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </span>
        <MenuButton
          ariaLabel={t('theme.label')}
          tooltip={t('theme.label')}
          icon={THEME_ICONS[theme.preference]}
          align="end"
          className="tip-end"
          entries={THEME_PREFERENCES.map((pref) => ({
            type: 'radio' as const,
            id: pref,
            label: t(`theme.${pref}`),
            icon: THEME_ICONS[pref],
            checked: theme.preference === pref,
            onSelect: () => setThemePreference(pref),
          }))}
        />
      </div>
    </header>
  );
}
