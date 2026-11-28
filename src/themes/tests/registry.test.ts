import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import en from '@/modules/i18n/locales/en/settings.json';
import { renderThemeBoot, themeBootData } from '@/themes/boot';
import { DEFAULT_THEME_ID, isThemeId, STOCK_THEME_ID, THEMES, themeById } from '@/themes/registry';
import { themeStylesheetsModule } from '@/themes/vitePlugin';

/**
 * [local] The registry is the one list of themes, and the app is decoupled from
 * any particular theme (docs/fork/THEMING.md, "Themes").
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const THEMES_DIR = path.join(SRC, 'themes');

/** Every app source file: src/ outside src/themes, without tests. */
const appSourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return full === THEMES_DIR || entry.name === 'tests' ? [] : appSourceFiles(full);
  return /\.(ts|tsx|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
});

const lookup = (tree: unknown, key: string): unknown =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);

describe('theme registry', () => {
  it('registers each id once, with the default and stock themes among them', () => {
    const ids = THEMES.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(isThemeId(DEFAULT_THEME_ID)).toBe(true);
    expect(isThemeId(STOCK_THEME_ID)).toBe(true);
    expect(DEFAULT_THEME_ID).not.toBe(STOCK_THEME_ID);
    expect(themeById(STOCK_THEME_ID).stylesheet).toBeNull();
  });

  it.each(THEMES.map((theme) => [theme.id, theme]))('keeps %s in the folder named by its id', (id, theme) => {
    expect(fs.existsSync(path.join(THEMES_DIR, id, 'index.ts'))).toBe(true);
    if (theme.stylesheet !== null) expect(fs.existsSync(path.join(THEMES_DIR, id, theme.stylesheet))).toBe(true);
  });

  it.each(THEMES.map((theme) => [theme.id, theme.labelKey]))('names %s in English', (_id, labelKey) => {
    expect(typeof lookup(en, labelKey)).toBe('string');
  });

  it('bundles the stylesheets in registry order', () => {
    const imports = THEMES.filter((theme) => theme.stylesheet !== null)
      .map((theme) => `import '/src/themes/${theme.id}/${theme.stylesheet}';`);
    expect(themeStylesheetsModule().split('\n')).toEqual(imports);
  });

  it('names no theme in app code: the app reads themes only from the registry', () => {
    const ids = THEMES.map((theme) => theme.id).filter((id) => id !== STOCK_THEME_ID);
    const mentions = new RegExp(`(['"\`])(${ids.join('|')})\\1`);
    const offenders = [...appSourceFiles(SRC), path.join(SRC, '..', 'index.html')]
      .filter((file) => mentions.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });

  // Labels, titles and placeholders are translated: a rule keyed on the English text stops applying
  // in every other language. Brand names (aria-label="Claude") are the same in every locale.
  it.each(THEMES.filter((theme) => theme.stylesheet !== null).map((theme) => [theme.id, theme.stylesheet as string]))(
    'keys %s on stable hooks, never on translated text',
    (id, stylesheet) => {
      const css = fs.readFileSync(path.join(THEMES_DIR, id, stylesheet), 'utf8');
      const textKeys = [...css.matchAll(/\[(aria-label|title|placeholder)[\^*$|~]?="([^"]*)"\]/g)]
        .map((match) => match[0])
        .filter((selector) => selector !== '[aria-label="Claude"]');
      expect(textKeys).toEqual([]);
    },
  );
});

describe('theme boot data', () => {
  it('carries every theme, the default and the stock id', () => {
    const data = themeBootData();
    expect(Object.keys(data.themes)).toEqual(THEMES.map((theme) => theme.id));
    expect(data.default).toBe(DEFAULT_THEME_ID);
    expect(data.stock).toBe(STOCK_THEME_ID);
  });

  it('refuses an index.html without its placeholders', () => {
    expect(() => renderThemeBoot('<html></html>')).toThrow(/__THEME_BOOT_DATA__/);
  });
});
