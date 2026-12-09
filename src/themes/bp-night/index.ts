import { NIGHT_COMPOSER_LAYOUT, NIGHT_SIDEBAR_LAYOUT, NIGHT_TRANSCRIPT_LAYOUT, nightFamily } from '../families/night';
import { defineTheme } from '../types';

/**
 * [local] BP Night: the black-and-pink look this build ships with (a layered near-black
 * canvas, one hot pink accent, white and greys; see docs/fork/THEMING.md), and the default
 * theme (formerly `night`; a stored "night" is unknown now and so resolves to the
 * default, BP Night). Dark only; system fonts, so it makes no font request; replies
 * sit on the canvas without a bubble; the canvas is near black from the first frame,
 * like the black launch screen.
 */
export const bpNightTheme = defineTheme({
  id: 'bp-night',
  labelKey: 'appearanceSettings.skin.bpNight',
  appearance: 'dark-only',
  assistantBubble: 'off',
  webFonts: [],
  family: nightFamily,
  stylesheet: 'bp-night.css',
  firstPaintDark: '#000',
  options: [],
  effects: [],
  composer: NIGHT_COMPOSER_LAYOUT,
  sidebar: NIGHT_SIDEBAR_LAYOUT,
  transcript: NIGHT_TRANSCRIPT_LAYOUT,
});
