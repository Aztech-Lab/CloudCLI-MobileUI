import { STOCK_COMPOSER_LAYOUT, STOCK_SIDEBAR_LAYOUT, STOCK_TRANSCRIPT_LAYOUT, STOCK_WEB_FONTS } from '../default';
import { defineTheme } from '../types';

/** [local] The look of the OTSR application (themes/otsr). */
export const otsrTheme = defineTheme({
  id: 'otsr',
  labelKey: 'appearanceSettings.skin.otsr',
  appearance: 'light-and-dark',
  assistantBubble: 'solid',
  webFonts: STOCK_WEB_FONTS,
  family: null,
  stylesheet: 'otsr.css',
  firstPaintDark: null,
  options: [
    { id: 'dotField', kind: 'select', default: 'faint', choices: [{ value: 'off' }, { value: 'faint' }, { value: 'normal' }, { value: 'strong' }] },
    { id: 'chamfers', kind: 'toggle', default: true },
    { id: 'monoLabels', kind: 'toggle', default: true },
    { id: 'squareMarks', kind: 'toggle', default: true },
  ],
  effects: [],
  composer: STOCK_COMPOSER_LAYOUT,
  sidebar: STOCK_SIDEBAR_LAYOUT,
  transcript: STOCK_TRANSCRIPT_LAYOUT,
});
