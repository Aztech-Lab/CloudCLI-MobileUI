import { STOCK_COMPOSER_LAYOUT, STOCK_SIDEBAR_LAYOUT, STOCK_TRANSCRIPT_LAYOUT, STOCK_WEB_FONTS } from '../default';
import { defineTheme } from '../types';

import { StarfieldEffect } from './StarfieldEffect';

/** [local] The look of the Aztech Labs website (themes/aztecan), with its starfield. */
export const aztecanTheme = defineTheme({
  id: 'aztecan',
  labelKey: 'appearanceSettings.skin.aztecan',
  appearance: 'light-and-dark',
  assistantBubble: 'solid',
  webFonts: [...STOCK_WEB_FONTS, 'Inter:wght@400..800'],
  family: null,
  stylesheet: 'aztecan.css',
  firstPaintDark: null,
  options: [
    { id: 'stars', kind: 'select', default: 'animated', choices: [{ value: 'off' }, { value: 'still' }, { value: 'animated' }] },
    { id: 'glassContrast', kind: 'select', default: 'standard', choices: [{ value: 'subtle' }, { value: 'standard' }, { value: 'strong' }, { value: 'solid' }] },
    { id: 'grid', kind: 'select', default: 'normal', choices: [{ value: 'off' }, { value: 'faint' }, { value: 'normal' }] },
    { id: 'halo', kind: 'toggle', default: true },
    { id: 'pillTabs', kind: 'toggle', default: true },
  ],
  effects: [StarfieldEffect],
  composer: STOCK_COMPOSER_LAYOUT,
  sidebar: STOCK_SIDEBAR_LAYOUT,
  transcript: STOCK_TRANSCRIPT_LAYOUT,
});
