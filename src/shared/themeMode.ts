import { readStoredSkin } from '@/shared/skin';
import type { ThemeMode } from '@/shared/types';
import { readUserPreference } from '@/shared/userSettings';
import { themeById } from '@/themes/registry';

/**
 * What the stored `theme` preference resolves to. ThemeProvider keeps the
 * `dark` class on <html> in step with it; index.html's boot script applies the
 * same rule before React mounts (src/shared/tests/bootScript.test.ts holds the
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

/** [local] Whether the active theme has no light look, so "system" means dark. */
export const skinIsDarkOnly = (): boolean => themeById(readStoredSkin()).appearance === 'dark-only';

/** The colour a mode resolves to right now. */
export const resolveIsDarkMode = (mode: ThemeMode): boolean =>
  mode === 'system' ? skinIsDarkOnly() || prefersDarkAppearance() : mode === 'dark';
