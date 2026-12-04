import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseMermaid, renderDiagramSvg } from '@opsdraw/core';
import { TEMPLATES } from '../src/templates/index';
import en from '../src/i18n/en';

describe('templates', () => {
  it('lists every .mmd file in the templates folder once', () => {
    const files = readdirSync(path.join(__dirname, '../src/templates')).filter((f) =>
      f.endsWith('.mmd'),
    );
    expect(TEMPLATES.map((t) => t.file).sort()).toEqual(files.sort());
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
  });

  it('has a translated name and description for each, and no others', () => {
    // The Messages type keeps the other seven locales in the same shape as English.
    expect(Object.keys(en.templates.items).sort()).toEqual(TEMPLATES.map((t) => t.id).sort());
  });

  it.each(TEMPLATES.map((t) => [t.id, t] as const))(
    '%s loads as an architecture diagram and draws a thumbnail',
    (_id, template) => {
      const result = parseMermaid(template.text);
      expect(result.kind).toBe('architecture');
      expect(result.errors).toEqual([]);
      expect(result.diagram.nodes.length).toBeGreaterThan(8);
      const svg = renderDiagramSvg(result.diagram, { embedSource: false });
      expect(svg).toMatch(/^<svg/);
    },
  );
});
