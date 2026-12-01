import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyAssistantBubble,
  ASSISTANT_BUBBLE_ATTRIBUTE,
  readStoredAssistantBubble,
} from '@/shared/assistantBubble';
import { applySkin, readStoredSkin, SKIN_ATTRIBUTE, SKIN_FAMILY_ATTRIBUTE } from '@/shared/skin';
import { readStoredThemeMode, resolveIsDarkMode } from '@/shared/themeMode';
import { resetUserPreferences, writeUserPreferences } from '@/shared/userSettings';
import { renderThemeBoot } from '@/themes/boot';
import { THEMES } from '@/themes/registry';

/**
 * [local] index.html applies the theme, the light/dark mode and the agent-bubble
 * style from the preference mirror before React mounts, with its own logic and
 * data generated from the theme registry. If the two resolutions disagree, the
 * first paint shows one look and React then switches to another. This renders
 * index.html as the Vite plugin does, runs the real boot script and React's own
 * resolution on the same stored preferences, and requires the same attributes
 * and `dark` class.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const html = renderThemeBoot(fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8'));
const bootScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((match) => match[1])
  .find((code) => code.includes('var BOOT ='));

const ATTRIBUTES = [SKIN_ATTRIBUTE, SKIN_FAMILY_ATTRIBUTE, ASSISTANT_BUBBLE_ATTRIBUTE];

const clearAttributes = () => {
  ATTRIBUTES.forEach((name) => document.documentElement.removeAttribute(name));
  document.documentElement.classList.remove('dark');
};
/** The skin, family and bubble attributes, then whether <html> is dark. */
const readAttributes = () => [
  ...ATTRIBUTES.map((name) => document.documentElement.getAttribute(name)),
  document.documentElement.classList.contains('dark'),
];

/** The attributes the boot script sets for `stored`, then the ones React sets. */
function bothResolutions(stored: Record<string, unknown>) {
  resetUserPreferences();
  writeUserPreferences(stored);

  clearAttributes();
  new Function(bootScript ?? '')();
  const boot = readAttributes();

  clearAttributes();
  applySkin(readStoredSkin());
  applyAssistantBubble(readStoredAssistantBubble());
  document.documentElement.classList.toggle('dark', resolveIsDarkMode(readStoredThemeMode()));
  const react = readAttributes();

  return { boot, react };
}

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  clearAttributes();
});

afterEach(clearAttributes);

describe('index.html boot script', () => {
  it('is found in index.html', () => {
    expect(bootScript).toBeDefined();
  });

  it('gives a user with no stored preferences the default skin, as React does', () => {
    const { boot, react } = bothResolutions({});
    expect(boot).toEqual(react);
    expect(boot).toEqual(['bp-night', 'night', 'off', true]);
  });

  it.each(THEMES.map((theme) => [theme.id]))('agrees with React on skin %s and its unset bubble style', (skin) => {
    const { boot, react } = bothResolutions({ skin });
    expect(boot).toEqual(react);
  });

  it.each([
    [{ skin: 'bp-night', assistantBubble: 'solid' }],
    [{ skin: 'bp-night', assistantBubble: 'translucent' }],
    [{ skin: 'default', assistantBubble: 'off' }],
    [{ assistantBubble: 'from-a-newer-client' }],
    [{ skin: 'otsr', assistantBubble: 'from-a-newer-client' }],
    [{ skin: 'from-a-newer-client' }],
    [{ skin: 'from-a-newer-client', assistantBubble: 'translucent' }],
    [{ skin: 'bp-night', theme: 'light' }],
    [{ skin: 'bp-night', theme: 'system' }],
    [{ skin: 'otsr', theme: 'dark' }],
    [{ skin: 'otsr', theme: 'system' }],
    [{ skin: 'default' }],
  ])('agrees with React on %j', (stored) => {
    const { boot, react } = bothResolutions(stored);
    expect(boot).toEqual(react);
  });

  it('gives an unknown skin the default skin, as React does', () => {
    const { boot } = bothResolutions({ skin: 'from-a-newer-client' });
    expect(boot).toEqual(['bp-night', 'night', 'off', true]);
  });

  it('gives a skin stored before the rename, "night", BP Night, as React does', () => {
    const { boot, react } = bothResolutions({ skin: 'night' });
    expect(boot).toEqual(react);
    expect(boot).toEqual(['bp-night', 'night', 'off', true]);
  });

  it.each([
    [{ skin: 'bp-night', theme: 'light' }, true],
    [{ skin: 'bp-night', theme: 'dark' }, true],
    [{ skin: 'volt', theme: 'light' }, true],
    [{ skin: 'otsr', theme: 'light' }, false],
    [{ skin: 'default', theme: 'light' }, false],
  ])('makes %j dark: %s, as React does (a dark-only theme ignores Light)', (stored, dark) => {
    const { boot, react } = bothResolutions(stored);
    expect(boot).toEqual(react);
    expect(boot[3]).toBe(dark);
  });

  it('applies the defaults when the mirror is unreadable', () => {
    localStorage.setItem('user-preferences', '{not json');
    clearAttributes();
    new Function(bootScript ?? '')();
    expect(readAttributes()).toEqual(['bp-night', 'night', 'off', true]);
  });
});
