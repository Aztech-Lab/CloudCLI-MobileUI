import { readUserPreference, writeUserPreference } from '@/shared/userSettings';
import { DEFAULT_THEME_ID, isThemeId, STOCK_THEME_ID, themeById, type ThemeId } from '@/themes/registry';

/**
 * [local] The active theme, as stored and rendered state (docs/fork/THEMING.md).
 *
 * The themes themselves are modules in src/themes, listed by its registry; this
 * module only stores the choice and applies it. The id is the `skin` user
 * preference, so it follows the user across devices like the light/dark mode
 * does, mirrored in localStorage so index.html can apply it before React mounts
 * (no flash), and set as `data-skin` on <html>, which the theme stylesheets key on.
 */

/** The id of the `<link>` that loads the active theme's web fonts. */
export const WEB_FONTS_LINK_ID = 'skin-web-fonts';

/** The Google Fonts stylesheet for `families`, or null when there are none. */
export function webFontsHref(families: readonly string[]): string | null {
  if (families.length === 0) return null;
  const query = families.map((family) => `family=${family}`).join('&');
  return `https://fonts.googleapis.com/css2?${query}&display=swap`;
}

/** The `<html>` attribute the theme stylesheets key on; also set by index.html. */
export const SKIN_ATTRIBUTE = 'data-skin';

/** The `<html>` attribute a theme family's shared stylesheet keys on; also set by index.html. */
export const SKIN_FAMILY_ATTRIBUTE = 'data-skin-family';

/** The stored theme, or the default theme for an absent or unknown value. */
export function readStoredSkin(): ThemeId {
  const stored = readUserPreference<unknown>('skin', DEFAULT_THEME_ID);
  return isThemeId(stored) ? stored : DEFAULT_THEME_ID;
}

/** Sets `name` on <html> to `value`, or removes it for null. */
const setRootAttribute = (name: string, value: string | null): void => {
  if (value === null) document.documentElement.removeAttribute(name);
  else document.documentElement.setAttribute(name, value);
};

/**
 * Applies a theme to the document: `data-skin`, and `data-skin-family` for a theme
 * that builds on a family. The stock theme removes the attribute rather than setting
 * `data-skin="default"`, so the unthemed stylesheet needs no selector.
 */
export function applySkin(skin: ThemeId): void {
  if (typeof document === 'undefined') return;
  setRootAttribute(SKIN_ATTRIBUTE, skin === STOCK_THEME_ID ? null : skin);
  setRootAttribute(SKIN_FAMILY_ATTRIBUTE, themeById(skin).family?.id ?? null);
}

/**
 * Loads the theme's web fonts, and drops the previous theme's: one `<link>` whose
 * href follows the theme, removed for a theme that needs none. A stylesheet added
 * from script never blocks rendering; `display=swap` shows text in the fallback
 * face until the font arrives.
 */
export function applySkinWebFonts(skin: ThemeId): void {
  if (typeof document === 'undefined') return;
  const href = webFontsHref(themeById(skin).webFonts);
  const current = document.getElementById(WEB_FONTS_LINK_ID);
  if (current?.getAttribute('href') === href) return;
  current?.remove();
  if (href === null) return;

  const link = document.createElement('link');
  link.id = WEB_FONTS_LINK_ID;
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

export function writeSkin(skin: ThemeId): void {
  writeUserPreference('skin', skin);
}
