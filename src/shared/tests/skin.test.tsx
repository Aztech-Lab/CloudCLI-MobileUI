import { act, renderHook } from '@testing-library/react';
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SkinProvider, useSkin } from '@/shared/context/SkinContext';
import {
  applySkin,
  DARK_ONLY_SKINS,
  isDarkOnlySkin,
  isSkinId,
  readStoredSkin,
  SKIN_ATTRIBUTE,
  SKIN_FAMILIES,
  SKIN_FAMILY_ATTRIBUTE,
  SKIN_IDS,
} from '@/shared/skin';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * [local] Skins are stored as the `skin` user preference and applied as
 * `data-skin` on <html>. The default skin must leave the document attribute-free,
 * so the unthemed stylesheet needs no selector; unknown values fall back to it.
 */

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(SkinProvider, null, children);

const skinAttribute = () => document.documentElement.getAttribute(SKIN_ATTRIBUTE);

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  document.documentElement.removeAttribute(SKIN_ATTRIBUTE);
  document.documentElement.removeAttribute(SKIN_FAMILY_ATTRIBUTE);
});

afterEach(() => {
  document.documentElement.removeAttribute(SKIN_ATTRIBUTE);
  document.documentElement.removeAttribute(SKIN_FAMILY_ATTRIBUTE);
});

describe('skin ids', () => {
  it('knows the default, OTSR, Aztecan, BP Night and Volt skins, nothing else', () => {
    expect(SKIN_IDS).toEqual(['default', 'otsr', 'aztecan', 'bp-night', 'volt']);
    expect(isSkinId('bp-night')).toBe(true);
    expect(isSkinId('otsr')).toBe(true);
    expect(isSkinId('aztecan')).toBe(true);
    expect(isSkinId('neon')).toBe(false);
    expect(isSkinId(null)).toBe(false);
  });

  it('reads the stored skin and falls back to the default for anything unknown', () => {
    expect(readStoredSkin()).toBe('default');
    writeUserPreference('skin', 'otsr');
    expect(readStoredSkin()).toBe('otsr');
    writeUserPreference('skin', 'from-a-newer-client');
    expect(readStoredSkin()).toBe('default');
  });

  it('applies a skin as a document attribute and removes it for the default', () => {
    applySkin('otsr');
    expect(skinAttribute()).toBe('otsr');
    applySkin('aztecan');
    expect(skinAttribute()).toBe('aztecan');
    applySkin('default');
    expect(skinAttribute()).toBeNull();
  });

  it('applies the night family with its members and removes it for any other skin', () => {
    const family = () => document.documentElement.getAttribute(SKIN_FAMILY_ATTRIBUTE);
    applySkin('bp-night');
    expect(family()).toBe('night');
    applySkin('volt');
    expect(family()).toBe('night');
    applySkin('otsr');
    expect(family()).toBeNull();
    applySkin('default');
    expect(family()).toBeNull();
  });

  it('only the night skins are dark only; an unset skin is still the default look', () => {
    expect(DARK_ONLY_SKINS).toEqual(['bp-night', 'volt']);
    expect(isDarkOnlySkin('default')).toBe(false);
    expect(isDarkOnlySkin('otsr')).toBe(false);
    expect(readStoredSkin()).toBe('default');
  });

  it("index.html's boot script knows the same families and dark-only skins", () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../../../index.html'), 'utf8');
    const families = html.match(/var families = (\{[^}]*\});/)?.[1];
    const darkOnly = html.match(/var darkOnly = (\[[^\]]*\]);/)?.[1];
    expect(families && JSON.parse(families.replace(/'/g, '"').replace(/(\w+):/g, '"$1":'))).toEqual(SKIN_FAMILIES);
    expect(darkOnly && JSON.parse(darkOnly.replace(/'/g, '"'))).toEqual(DARK_ONLY_SKINS);
  });
});

describe('SkinProvider', () => {
  it('starts from the stored skin and applies it', () => {
    writeUserPreference('skin', 'otsr');
    const { result } = renderHook(() => useSkin(), { wrapper });
    expect(result.current.skin).toBe('otsr');
    expect(skinAttribute()).toBe('otsr');
  });

  it('stores an explicit choice and applies it', () => {
    const { result } = renderHook(() => useSkin(), { wrapper });
    expect(skinAttribute()).toBeNull();

    act(() => result.current.setSkin('otsr'));
    expect(result.current.skin).toBe('otsr');
    expect(skinAttribute()).toBe('otsr');
    expect(readUserPreference('skin', 'default')).toBe('otsr');

    act(() => result.current.setSkin('default'));
    expect(skinAttribute()).toBeNull();
    expect(readUserPreference('skin', 'x')).toBe('default');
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
