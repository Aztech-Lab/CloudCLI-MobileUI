import { readStoredSkin } from '@/shared/skin';
import type { ThemeMode } from '@/shared/types';
import { readUserPreference } from '@/shared/userSettings';
import { themeById } from '@/themes/registry';

/**
 * What the stored `theme` preference resolves to. ThemeProvider keeps the
 * `dark` class on <html> in step with it; index.html's boot script applies the
 * same rule before React mounts (src/shared/tests/bootScript.dom.test.ts holds the
 * two together).
 */

/**
 * Reads the stored preference as a theme mode.
 *
 * Only `'dark'` and `'light'` were ever written before the system option
 * existed, so anything else — `'system'`, an absent value, or a value a newer
 * client wrote — means "follow the OS", which is also the default.
 */
export const readStoredThemeMode = (): ThemeMode => {
  const savedTheme = readUserPreference<string | null>('theme', null);
  return savedTheme === 'dark' || savedTheme === 'light' ? savedTheme : 'system';
};

/** Whether the OS currently asks for a dark appearance; false when unknown. */
const prefersDarkAppearance = (): boolean =>
  Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);

/** [local] Whether the active theme has no light look, so the light/dark setting is ignored. */
export const themeIsDarkOnly = (): boolean => themeById(readStoredSkin()).appearance === 'dark-only';

/**
 * The colour a mode resolves to right now. [local] A dark-only theme is dark
 * whatever the mode, an explicit Light included; the mode itself is kept, so a
 * theme with a light look gets the user's choice back.
 */
export const resolveIsDarkMode = (mode: ThemeMode): boolean =>
  themeIsDarkOnly() || (mode === 'system' ? prefersDarkAppearance() : mode === 'dark');
