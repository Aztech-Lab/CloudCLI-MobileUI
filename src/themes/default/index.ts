import type { SidebarLayout, TranscriptLayout } from '../chromeLayout';
import { defineComposerLayout } from '../composerLayout';
import { defineTheme } from '../types';

/**
 * [local] The stock look, shown as "Original": the unthemed stylesheet. Applying
 * it removes the `data-skin` attribute (STOCK_THEME_ID in the registry), so the
 * stock CSS needs no selector. The id `default` is historical: stored preferences
 * hold it.
 */

/**
 * The Google Fonts families the stock stylesheet names. Every theme is layered on
 * the stock stylesheet, so a theme that keeps any stock face lists these too.
 */
export const STOCK_WEB_FONTS = ['Encode+Sans:wght@400;500;600;700', 'Merriweather:ital,wght@0,400;0,700;1,400;1,700'] as const;

/**
 * The stock composer toolbar: every control in the row, tools at the start, the
 * schedule key, the model, mode and plan usage pills at the end, the send hint
 * below on large screens. Themes that keep the stock structure use it as is.
 */
export const STOCK_COMPOSER_LAYOUT = defineComposerLayout({
  start: ['attach', 'voice', 'clearContext', 'commands', 'clearInput'],
  end: ['schedule', 'model', 'mode', 'planUsage'],
  sendMenu: [],
  submitHint: true,
});

/** The stock sidebar: the project links and the version line in the footer, the star badge on top. */
export const STOCK_SIDEBAR_LAYOUT: SidebarLayout = { projectLinks: true };

/** The stock transcript: an avatar beside each message. */
export const STOCK_TRANSCRIPT_LAYOUT: TranscriptLayout = { avatars: true };

export const defaultTheme = defineTheme({
  id: 'default',
  labelKey: 'appearanceSettings.skin.default',
  appearance: 'light-and-dark',
  assistantBubble: 'solid',
  webFonts: STOCK_WEB_FONTS,
  family: null,
  stylesheet: null,
  firstPaintDark: null,
  options: [],
  effects: [],
  composer: STOCK_COMPOSER_LAYOUT,
  sidebar: STOCK_SIDEBAR_LAYOUT,
  transcript: STOCK_TRANSCRIPT_LAYOUT,
});
