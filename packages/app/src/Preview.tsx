import { useEffect, useMemo, useRef, useState } from 'react';
import mermaid from 'mermaid';
import { useTranslation } from 'react-i18next';
import { asGitHubRenders, type Diagram } from '@opsdraw/core';
import { UiIcon, usePacksVersion } from './Icon';
import { builtinFor, isPrefixedIcon, toBuiltinIcons } from './builtinIcons';
import { storage } from './storage';
import { getTheme, useTheme } from './theme';

let counter = 0;

/** Sets up Mermaid in the current light or dark theme; call again when the theme changes. */
export function initMermaid(dark = getTheme().resolved === 'dark') {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: dark ? 'dark' : 'default',
  });
}

/** Renders Mermaid source to an SVG string with the real Mermaid renderer. */
export async function renderMermaid(text: string): Promise<string> {
  const { svg } = await mermaid.render(`opsdraw-${++counter}`, text);
  return svg;
}

/** Shows what GitHub, GitLab or any Mermaid renderer will draw from this file. */
export function Preview({
  text,
  diagram,
  onChange,
}: {
  text: string;
  /** The architecture diagram the text describes, if it is one. */
  diagram?: Diagram;
  onChange(d: Diagram): void;
}) {
  const { t } = useTranslation();
  const packs = usePacksVersion();
  const theme = useTheme().resolved;
  const [svg, setSvg] = useState('');
  const [error, setError] = useState('');
  const latest = useRef(0);
  const [asGitHub, setAsGitHub] = useState(() => storage.get('github-preview') === 'on');
  function toggleAsGitHub() {
    setAsGitHub(!asGitHub);
    storage.set('github-preview', asGitHub ? 'off' : 'on');
  }
  const github = useMemo(() => (asGitHub ? asGitHubRenders(text) : null), [asGitHub, text]);
  const shown = github?.text ?? text;

  useEffect(() => {
    const run = ++latest.current;
    initMermaid(theme === 'dark');
    const t = setTimeout(() => {
      renderMermaid(shown).then(
        (out) => {
          if (run !== latest.current) return;
          setSvg(out);
          setError('');
        },
        (e: unknown) => run === latest.current && setError(String((e as Error)?.message ?? e)),
      );
    }, 250);
    return () => clearTimeout(t);
  }, [shown, packs, theme]);

  const packIcons = diagram?.nodes.filter((n) => isPrefixedIcon(n.icon)) ?? [];
  const mappable = packIcons.filter((n) => builtinFor(n.icon)).length;

  return (
    <div className="preview-wrap">
      <div className="preview-bar tip-start">
        <button
          type="button"
          className="sm ghost"
          aria-pressed={asGitHub}
          data-tooltip={t('preview.asGitHubHint')}
          data-testid="github-preview-toggle"
          onClick={toggleAsGitHub}
        >
          <UiIcon name={asGitHub ? 'square-check' : 'square'} />
          {t('preview.asGitHub')}
        </button>
        {github && (
          <span className="preview-note" role="status" data-testid="github-preview-note">
            {github.replaced.length
              ? t('preview.asGitHubReplaced', { count: github.replaced.length })
              : t('preview.asGitHubAllDrawn')}
          </span>
        )}
      </div>
      {diagram && packIcons.length > 0 && (
        <div className="banner info" role="note" data-testid="github-icons-hint">
          <span>{t('preview.githubIcons')}</span>
          <button
            className="sm"
            disabled={!mappable}
            onClick={() => onChange(toBuiltinIcons(diagram).diagram)}
          >
            {t('preview.useBuiltins')}
          </button>
        </div>
      )}
      <PreviewSvg svg={svg} error={error} />
    </div>
  );
}

function PreviewSvg({ svg, error }: { svg: string; error: string }) {
  return (
    <div className="preview" dir="ltr">
      {error && <pre className="preview-error">{error}</pre>}
      {/* Mermaid output, rendered with securityLevel "strict" (sanitized by Mermaid). */}
      <div
        className="preview-svg"
        data-testid="preview-svg"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}
