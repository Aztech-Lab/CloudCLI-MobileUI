import { createContext, useContext } from 'react';

import { themeById, type ThemeId } from '@/themes/registry';
import type { ThemeOptionValue, ThemeOptionValues } from '@/themes/types';

export type SkinContextValue = {
  /** The active theme's id (src/themes/registry.ts). */
  skin: ThemeId;
  setSkin: (skin: ThemeId) => void;
  /** The active theme's option values, every declared option present. */
  skinOptions: ThemeOptionValues;
  setSkinOption: (optionId: string, value: ThemeOptionValue) => void;
};

export const SkinContext = createContext<SkinContextValue | null>(null);

export const useSkin = () => {
  const context = useContext(SkinContext);
  if (!context) {
    throw new Error('useSkin must be used within a SkinProvider');
  }
  return context;
};

/** The active theme's definition: the structure it declares as data (composer, sidebar, transcript). */
export const useActiveTheme = () => themeById(useSkin().skin);
