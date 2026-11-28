import { defineTheme } from '../types';

/**
 * [local] BP Night: the black-and-rose look this build ships with, and the default
 * theme (formerly `night`; a stored "night" is unknown now and so resolves to the
 * default, BP Night). Dark only; system fonts, so it makes no font request; replies
 * sit on the canvas without a bubble; the canvas is black from the first frame,
 * like the launch screen.
 */
export const bpNightTheme = defineTheme({
  id: 'bp-night',
  labelKey: 'appearanceSettings.skin.bpNight',
  appearance: 'dark-only',
  assistantBubble: 'off',
  webFonts: [],
  stylesheet: 'bp-night.css',
  firstPaintDark: '#000',
  options: [],
  effects: [],
});
