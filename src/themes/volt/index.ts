import { NIGHT_COMPOSER_LAYOUT, NIGHT_SIDEBAR_LAYOUT, NIGHT_TRANSCRIPT_LAYOUT, nightFamily } from '../families/night';
import { defineTheme } from '../types';

/**
 * [local] Volt: electric lime on an olive-black canvas (green-tinted whites, olive greys,
 * one chartreuse accent with a tasteful glow; see docs/fork/THEMING.md, "Volt"). Built
 * on BP Night's structure with its own palette. Dark only; system fonts, so it makes no
 * font request; replies sit on the canvas without a bubble; the canvas is painted from
 * the first frame.
 */
export const voltTheme = defineTheme({
  id: 'volt',
  labelKey: 'appearanceSettings.skin.volt',
  appearance: 'dark-only',
  assistantBubble: 'off',
  webFonts: [],
  family: nightFamily,
  stylesheet: 'volt.css',
  firstPaintDark: '#050703',
  options: [],
  effects: [],
  composer: NIGHT_COMPOSER_LAYOUT,
  sidebar: NIGHT_SIDEBAR_LAYOUT,
  transcript: NIGHT_TRANSCRIPT_LAYOUT,
});
