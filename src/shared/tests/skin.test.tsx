import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SkinProvider, useSkin } from '@/shared/context/SkinContext';
import {
  applySkin,
  applySkinWebFonts,
  DEFAULT_SKIN,
  isSkinId,
  readStoredSkin,
  SKIN_ATTRIBUTE,
  SKIN_IDS,
  STOCK_SKIN,
  WEB_FONTS_LINK_ID,
} from '@/shared/skin';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * [local] Skins are stored as the `skin` user preference and applied as
 * `data-skin` on <html>. The stock skin must leave the document attribute-free,
 * so the unthemed stylesheet needs no selector. An unset or unknown value means
 * the default skin, night, which is a different skin from the stock one.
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
  it('knows the night, stock, OTSR and Aztecan skins, nothing else', () => {
    expect(SKIN_IDS).toEqual(['night', 'default', 'otsr', 'aztecan']);
    expect(isSkinId('night')).toBe(true);
    expect(isSkinId('otsr')).toBe(true);
    expect(isSkinId('aztecan')).toBe(true);
    expect(isSkinId('neon')).toBe(false);
    expect(isSkinId(null)).toBe(false);
  });

  it('keeps the default skin and the stock skin apart', () => {
    expect(DEFAULT_SKIN).toBe('night');
    expect(STOCK_SKIN).toBe('default');
  });

  it('reads the stored skin and falls back to the default skin for anything unset or unknown', () => {
    expect(readStoredSkin()).toBe('night');
    writeUserPreference('skin', 'otsr');
    expect(readStoredSkin()).toBe('otsr');
    writeUserPreference('skin', 'default');
    expect(readStoredSkin()).toBe('default');
    writeUserPreference('skin', 'from-a-newer-client');
    expect(readStoredSkin()).toBe('night');
  });

  it('applies a skin as a document attribute and removes it for the stock skin', () => {
    applySkin('night');
    expect(skinAttribute()).toBe('night');
    applySkin('otsr');
    expect(skinAttribute()).toBe('otsr');
    applySkin('aztecan');
    expect(skinAttribute()).toBe('aztecan');
    applySkin('default');
    expect(skinAttribute()).toBeNull();
  });
});

describe('skin web fonts', () => {
  it('loads no font for night, which uses the system fonts', () => {
    applySkinWebFonts('night');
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
    applySkinWebFonts('night');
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

  it('starts a user who never chose a skin on night, with no font request', () => {
    const { result } = renderHook(() => useSkin(), { wrapper });
    expect(result.current.skin).toBe('night');
    expect(skinAttribute()).toBe('night');
    expect(webFontsHref()).toBeNull();
    expect(readUserPreference('skin', null), 'the default is not something to record').toBeNull();
  });

  it('stores an explicit choice and applies it', () => {
    const { result } = renderHook(() => useSkin(), { wrapper });
    expect(skinAttribute()).toBe('night');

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
