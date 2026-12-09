import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderHook } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '@/shared/context/ThemeProvider';
import { resetUserPreferences, writeUserPreference } from '@/shared/userSettings';
import { themeById, type ThemeId } from '@/themes/registry';

/**
 * [local] The browser's theme-color follows the app theme. Its colours are
 * theme-ready: a theme may override them with --app-theme-color-{dark|light};
 * without one they are the previous constants.
 */

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(ThemeProvider, null, children);

const THEMES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'themes');

/** Loads a theme's real stylesheet into the document, as the app bundles it. */
function loadSkinStylesheet(skin: ThemeId) {
  const style = document.createElement('style');
  style.dataset.testSkin = skin;
  style.textContent = fs.readFileSync(path.join(THEMES_DIR, skin, themeById(skin).stylesheet as string), 'utf8');
  document.head.appendChild(style);
}

function themeColor() {
  return document.querySelector('meta[name="theme-color"]')?.getAttribute('content');
}

describe('theme-color meta tokens', () => {
  beforeEach(() => {
    localStorage.clear();
    resetUserPreferences();
    // [local] Light and dark both: the stock theme has both looks (the default, BP Night, is dark only).
    writeUserPreference('skin', 'default');
    document.documentElement.classList.remove('dark');
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = '#ffffff';
    document.head.appendChild(meta);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.querySelectorAll('meta[name="theme-color"], style[data-test-skin]').forEach((node) => node.remove());
    document.documentElement.removeAttribute('data-skin');
  });

  it('uses the built-in colours when no theme overrides them', () => {
    writeUserPreference('theme', 'dark');
    const { unmount } = renderHook(() => null, { wrapper });
    expect(themeColor()).toBe('#141414');
    unmount();

    writeUserPreference('theme', 'light');
    renderHook(() => null, { wrapper });
    expect(themeColor()).toBe('#f6f4ef');
  });

  it('uses the theme override for the active mode', () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      getPropertyValue: (name: string) => ({
        '--app-theme-color-dark': '#0f1112',
        '--app-theme-color-light': '#ebebe8',
      } as Record<string, string>)[name] ?? '',
    } as unknown as CSSStyleDeclaration);

    writeUserPreference('theme', 'dark');
    const { unmount } = renderHook(() => null, { wrapper });
    expect(themeColor()).toBe('#0f1112');
    unmount();

    writeUserPreference('theme', 'light');
    renderHook(() => null, { wrapper });
    expect(themeColor()).toBe('#ebebe8');
  });

  // [local] The status bar sits over the BP Night canvas; #141414 there left a grey band above the near-black page.
  it('paints the browser chrome in the BP Night canvas, and leaves other themes theirs', () => {
    loadSkinStylesheet('bp-night');
    loadSkinStylesheet('otsr');
    writeUserPreference('theme', 'dark');

    document.documentElement.setAttribute('data-skin', 'bp-night');
    const { unmount } = renderHook(() => null, { wrapper });
    expect(themeColor()).toBe('#0b0b0d');
    unmount();

    document.documentElement.setAttribute('data-skin', 'otsr');
    renderHook(() => null, { wrapper });
    expect(themeColor()).toBe('#0f1112');
  });

  // Volt's canvas is black with an olive cast; the status bar takes the same colour, so the two meet without a seam.
  it('paints the browser chrome in the Volt canvas under Volt', () => {
    loadSkinStylesheet('volt');
    writeUserPreference('theme', 'dark');
    document.documentElement.setAttribute('data-skin', 'volt');
    renderHook(() => null, { wrapper });
    expect(themeColor()).toBe('#050703');
  });
});
