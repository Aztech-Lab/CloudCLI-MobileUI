import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useSkin } from '@/shared/context/SkinContext';
import { SkinProvider } from '@/shared/context/SkinProvider';
import { applySkin, applySkinWebFonts, readStoredSkin, SKIN_ATTRIBUTE, SKIN_FAMILY_ATTRIBUTE, WEB_FONTS_LINK_ID } from '@/shared/skin';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';
import { DEFAULT_THEME_ID, isThemeId, STOCK_THEME_ID, THEMES } from '@/themes/registry';

/**
 * [local] Skins are stored as the `skin` user preference and applied as
 * `data-skin` on <html>. The stock skin must leave the document attribute-free,
 * so the unthemed stylesheet needs no selector. An unset or unknown value means
 * the default theme, BP Night, which is a different theme from the stock one.
 */

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(SkinProvider, null, children);

const skinAttribute = () => document.documentElement.getAttribute(SKIN_ATTRIBUTE);

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  document.documentElement.removeAttribute(SKIN_ATTRIBUTE);
});

afterEach(() => {
  document.documentElement.removeAttribute(SKIN_ATTRIBUTE);
  document.getElementById(WEB_FONTS_LINK_ID)?.remove();
});

const webFontsHref = () => document.getElementById(WEB_FONTS_LINK_ID)?.getAttribute('href') ?? null;

describe('skin ids', () => {
  it('knows the BP Night, Volt, stock, OTSR and Aztecan themes, nothing else', () => {
    expect(THEMES.map((theme) => theme.id)).toEqual(['bp-night', 'volt', 'default', 'otsr', 'aztecan']);
    expect(isThemeId('bp-night')).toBe(true);
    expect(isThemeId('volt')).toBe(true);
    expect(isThemeId('otsr')).toBe(true);
    expect(isThemeId('aztecan')).toBe(true);
    expect(isThemeId('neon')).toBe(false);
    expect(isThemeId('toString')).toBe(false);
    expect(isThemeId(null)).toBe(false);
  });

  it('keeps the default theme and the stock theme apart', () => {
    expect(DEFAULT_THEME_ID).toBe('bp-night');
    expect(STOCK_THEME_ID).toBe('default');
  });

  it('reads the stored skin and falls back to the default skin for anything unset or unknown', () => {
    expect(readStoredSkin()).toBe('bp-night');
    writeUserPreference('skin', 'otsr');
    expect(readStoredSkin()).toBe('otsr');
    writeUserPreference('skin', 'default');
    expect(readStoredSkin()).toBe('default');
    writeUserPreference('skin', 'from-a-newer-client');
    expect(readStoredSkin()).toBe('bp-night');
  });

  it('gives a preference stored before the rename, "night", BP Night: the unknown-id fallback covers it', () => {
    writeUserPreference('skin', 'night');
    expect(isThemeId('night')).toBe(false);
    expect(readStoredSkin()).toBe('bp-night');
  });

  it('applies a skin as a document attribute and removes it for the stock skin', () => {
    applySkin('bp-night');
    expect(skinAttribute()).toBe('bp-night');
    applySkin('otsr');
    expect(skinAttribute()).toBe('otsr');
    applySkin('aztecan');
    expect(skinAttribute()).toBe('aztecan');
    applySkin('default');
    expect(skinAttribute()).toBeNull();
  });

  it("sets a family member's family and removes it for a standalone or the stock skin", () => {
    const familyAttribute = () => document.documentElement.getAttribute(SKIN_FAMILY_ATTRIBUTE);
    applySkin('volt');
    expect(familyAttribute()).toBe('night');
    applySkin('otsr');
    expect(familyAttribute()).toBeNull();
    applySkin('bp-night');
    expect(familyAttribute()).toBe('night');
    applySkin('default');
    expect(familyAttribute()).toBeNull();
  });
});

describe('skin web fonts', () => {
  it('loads no font for BP Night, which uses the system fonts', () => {
    applySkinWebFonts('bp-night');
    expect(webFontsHref()).toBeNull();
  });

  it('loads the stock fonts for the stock skin, and Inter too for Aztecan', () => {
    applySkinWebFonts('default');
    expect(webFontsHref()).toMatch(/^https:\/\/fonts\.googleapis\.com\/css2\?family=Encode\+Sans.*&family=Merriweather.*&display=swap$/);
    expect(webFontsHref()).not.toMatch(/Inter/);

    applySkinWebFonts('aztecan');
    expect(webFontsHref()).toMatch(/family=Inter/);
    expect(document.querySelectorAll(`#${WEB_FONTS_LINK_ID}`)).toHaveLength(1);
  });

  it('drops the fonts again when switching to a skin that needs none', () => {
    applySkinWebFonts('default');
    applySkinWebFonts('bp-night');
    expect(document.getElementById(WEB_FONTS_LINK_ID)).toBeNull();
  });
});

describe('SkinProvider', () => {
  it('starts from the stored skin and applies it', () => {
    writeUserPreference('skin', 'otsr');
    const { result } = renderHook(() => useSkin(), { wrapper });
    expect(result.current.skin).toBe('otsr');
    expect(skinAttribute()).toBe('otsr');
  });

  it('starts a user who never chose a skin on BP Night, with no font request', () => {
    const { result } = renderHook(() => useSkin(), { wrapper });
    expect(result.current.skin).toBe('bp-night');
    expect(skinAttribute()).toBe('bp-night');
    expect(webFontsHref()).toBeNull();
    expect(readUserPreference('skin', null), 'the default is not something to record').toBeNull();
  });

  it('stores an explicit choice and applies it', () => {
    const { result } = renderHook(() => useSkin(), { wrapper });
    expect(skinAttribute()).toBe('bp-night');

    act(() => result.current.setSkin('otsr'));
    expect(result.current.skin).toBe('otsr');
    expect(skinAttribute()).toBe('otsr');
    expect(readUserPreference('skin', 'default')).toBe('otsr');

    act(() => result.current.setSkin('default'));
    expect(skinAttribute()).toBeNull();
    expect(readUserPreference('skin', 'x')).toBe('default');
    expect(webFontsHref()).toMatch(/Encode\+Sans/);
  });

  it('follows a change arriving from the preference store without writing it back', () => {
    const { result } = renderHook(() => useSkin(), { wrapper });
    act(() => writeUserPreference('skin', 'otsr'));
    expect(result.current.skin).toBe('otsr');
    expect(skinAttribute()).toBe('otsr');
  });

  it('mirrors the skin where index.html reads it before React mounts', () => {
    const { result } = renderHook(() => useSkin(), { wrapper });
    act(() => result.current.setSkin('otsr'));
    const mirror = JSON.parse(localStorage.getItem('user-preferences') ?? '{}') as { skin?: string };
    expect(mirror.skin).toBe('otsr');
  });
});
