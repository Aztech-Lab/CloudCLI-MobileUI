import { defineTheme } from '../types';

/**
 * [local] The black-and-rose look this build ships with, and the default theme.
 * Dark only; system fonts, so it makes no font request; replies sit on the canvas
 * without a bubble; the canvas is black from the first frame, like the launch screen.
 */
export const nightTheme = defineTheme({
  id: 'night',
  labelKey: 'appearanceSettings.skin.night',
  appearance: 'dark-only',
  assistantBubble: 'off',
  webFonts: [],
  stylesheet: 'night.css',
  firstPaintDark: '#000',
  options: [],
  effects: [],
});
