import { aztecanTheme } from './aztecan';
import { bpNightTheme } from './bp-night';
import { defaultTheme } from './default';
import { otsrTheme } from './otsr';
import type { ThemeDefinition } from './types';
import { voltTheme } from './volt';

/**
 * [local] The one list of themes (docs/fork/THEMING.md, "The registry"). The app
 * reads themes only from here: the picker, the stylesheets, the boot script, the
 * light/dark rule, the bubble default, the web fonts and the effects.
 *
 * Order is the picker order and the stylesheet order.
 */

export const THEMES = [bpNightTheme, voltTheme, defaultTheme, otsrTheme, aztecanTheme] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

export type RegisteredTheme = ThemeDefinition<ThemeId>;

/** What an unset or unknown `skin` preference resolves to. */
export const DEFAULT_THEME_ID: ThemeId = bpNightTheme.id;

/** The unthemed stylesheet: applied by removing the `data-skin` attribute. */
export const STOCK_THEME_ID: ThemeId = defaultTheme.id;

const THEMES_BY_ID = new Map<string, RegisteredTheme>(THEMES.map((theme) => [theme.id, theme]));

export const isThemeId = (value: unknown): value is ThemeId =>
  typeof value === 'string' && THEMES_BY_ID.has(value);

export const themeById = (id: ThemeId): RegisteredTheme => THEMES_BY_ID.get(id) as RegisteredTheme;
