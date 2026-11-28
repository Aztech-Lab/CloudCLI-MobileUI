import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import { applySkin, applySkinWebFonts, readStoredSkin, writeSkin } from '@/shared/skin';
import { applySkinOptions, readStoredSkinOptions, writeSkinOption } from '@/shared/skinOptions';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import { themeById, type ThemeId } from '@/themes/registry';
import type { ThemeOptionValue, ThemeOptionValues } from '@/themes/types';

type SkinContextValue = {
  /** The active theme's id (src/themes/registry.ts). */
  skin: ThemeId;
  setSkin: (skin: ThemeId) => void;
  /** The active theme's option values, every declared option present. */
  skinOptions: ThemeOptionValues;
  setSkinOption: (optionId: string, value: ThemeOptionValue) => void;
};

const SkinContext = createContext<SkinContextValue | null>(null);

export const useSkin = () => {
  const context = useContext(SkinContext);
  if (!context) {
    throw new Error('useSkin must be used within a SkinProvider');
  }
  return context;
};

/**
 * [local] Mounted once by App, beside ThemeProvider. Keeps `data-skin` and the
 * theme's `data-skin-*` option attributes on <html> in step with the stored
 * preferences, which index.html already applied from the localStorage mirror
 * before React mounted, so there is no flash. Also loads the theme's web fonts and
 * renders its effects.
 *
 * Mirrors ThemeProvider: the only writes are explicit choices (setSkin,
 * setSkinOption); a value arriving from the store (another device, another tab,
 * the hydrate) is applied but never written back.
 */
export const SkinProvider = ({ children }: { children: ReactNode }) => {
  const [skin, setSkinState] = useState<ThemeId>(readStoredSkin);
  const [skinOptions, setSkinOptionsState] = useState<ThemeOptionValues>(() => readStoredSkinOptions(readStoredSkin()));

  useEffect(() => subscribeToUserPreferences(() => {
    const storedSkin = readStoredSkin();
    setSkinState(storedSkin);
    setSkinOptionsState(readStoredSkinOptions(storedSkin));
  }), []);

  useEffect(() => {
    applySkin(skin);
    applySkinOptions(skin, skinOptions);
  }, [skin, skinOptions]);

  useEffect(() => {
    applySkinWebFonts(skin);
  }, [skin]);

  const setSkin = useCallback((next: ThemeId) => {
    writeSkin(next);
    setSkinState(next);
    setSkinOptionsState(readStoredSkinOptions(next));
  }, []);

  const setSkinOption = useCallback((optionId: string, value: ThemeOptionValue) => {
    writeSkinOption(skin, optionId, value);
    setSkinOptionsState(readStoredSkinOptions(skin));
  }, [skin]);

  const value = useMemo<SkinContextValue>(
    () => ({ skin, setSkin, skinOptions, setSkinOption }),
    [skin, setSkin, skinOptions, setSkinOption],
  );

  return (
    <SkinContext.Provider value={value}>
      {themeById(skin).effects.map((Effect, index) => (
        <Effect key={`${skin}-${index}`} options={skinOptions} />
      ))}
      {children}
    </SkinContext.Provider>
  );
};
