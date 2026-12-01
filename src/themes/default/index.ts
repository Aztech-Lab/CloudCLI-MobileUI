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
});
