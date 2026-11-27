import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

/**
 * [local] Skins: visual themes layered on top of the light/dark mode.
 *
 * A skin is a stylesheet that overrides the design tokens (docs/fork/THEMING.md)
 * under `:root[data-skin="<id>"]`. The id is stored as the `skin` user preference,
 * so it follows the user across devices like the theme does, and mirrored in
 * localStorage so index.html can apply it before React mounts (no flash).
 *
 * Two ids are special, and they are different ids:
 * - the stock skin (`default`) sets no attribute at all, so with it the app is
 *   exactly the unthemed stylesheet;
 * - the default skin (`night`) is what a user who never chose a skin gets.
 *
 * What a skin implies beyond its stylesheet is declared here as data, one record
 * per concern, keyed by skin id (the agent-bubble default lives with the bubble,
 * in src/shared/assistantBubble.ts; the per-skin options in skinOptions.ts).
 */

export const SKIN_IDS = ['night', 'default', 'otsr', 'aztecan'] as const;

export type SkinId = (typeof SKIN_IDS)[number];

/** The unthemed stylesheet: applied by removing the attribute. */
export const STOCK_SKIN: SkinId = 'default';

/** What an unset (or unknown) preference means; also hard-coded in index.html's boot script. */
export const DEFAULT_SKIN: SkinId = 'night';

/**
 * How a skin relates to the light/dark mode. `dark-only` skins resolve the
 * "system" theme to dark whatever the OS says (src/shared/context/ThemeContext.tsx);
 * an explicit Light still wins and shows the stock light look.
 */
export type SkinAppearance = 'light-and-dark' | 'dark-only';

export const SKIN_APPEARANCE: Record<SkinId, SkinAppearance> = {
  night: 'dark-only',
  default: 'light-and-dark',
  otsr: 'light-and-dark',
  aztecan: 'light-and-dark',
};

/** The `<html>` attribute the skin stylesheets key on; also read by index.html. */
export const SKIN_ATTRIBUTE = 'data-skin';

/** The localStorage mirror of the preference store, read by index.html before React. */
export const PREFERENCES_MIRROR_STORAGE_KEY = 'user-preferences';

export function isSkinId(value: unknown): value is SkinId {
  return typeof value === 'string' && (SKIN_IDS as readonly string[]).includes(value);
}

/** The stored skin, or the default for an absent or unknown value. */
export function readStoredSkin(): SkinId {
  const stored = readUserPreference<unknown>('skin', DEFAULT_SKIN);
  return isSkinId(stored) ? stored : DEFAULT_SKIN;
}

/**
 * Applies a skin to the document. The stock skin removes the attribute rather
 * than setting `data-skin="default"`, so the unthemed stylesheet needs no selector.
 */
export function applySkin(skin: SkinId): void {
  if (typeof document === 'undefined') return;
  if (skin === STOCK_SKIN) {
    document.documentElement.removeAttribute(SKIN_ATTRIBUTE);
  } else {
    document.documentElement.setAttribute(SKIN_ATTRIBUTE, skin);
  }
}

export function writeSkin(skin: SkinId): void {
  writeUserPreference('skin', skin);
}
