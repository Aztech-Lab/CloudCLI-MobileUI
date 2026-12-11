import { useCallback, useSyncExternalStore } from 'react';

import {
  readUserPreference,
  subscribeToUserPreferences,
  writeUserPreference,
} from '@/shared/userSettings';

/**
 * [local] Phone and navigation preferences of CloudCLI-MobileUI, set in Settings > MobileUI.
 * Stored as the `mobileUi` user preference (one object), so they follow the user across
 * devices like the other settings. The defaults are what the app did before these switches
 * existed, so a user who never opens them sees no change; the one exception is the compact
 * phone composer, which is the fix for a toolbar that wrapped onto two rows.
 */

/**
 * The composer toolbar layouts. `standard`: every button in the row, as upstream (it wraps).
 * `compact`: on phones the row stays one line and clear context, schedule, the commands list
 * and voice input move into a "⋯" menu. `oneRow`: the BP Night toolbar on every screen, one flat
 * row like a CLI status line (attach, commands, voice … model, mode, tokens, send), with
 * schedule and clear context in a "⋯" menu.
 */
export const COMPOSER_TOOLBARS = ['standard', 'compact', 'oneRow'] as const;

export type ComposerToolbar = (typeof COMPOSER_TOOLBARS)[number];

export type MobileUiPreferences = {
  /** Swipe left/right in the workspace (phones) to switch tabs or open the menu. */
  swipeNavigation: boolean;
  /** The home screen lists recent conversations and projects instead of the plain intro. */
  homeRecents: boolean;
  /**
   * The composer toolbar layout (COMPOSER_TOOLBARS). Stored as `composerToolbar`; a store that
   * only has the older `compactComposer: false` switch reads as `standard`.
   */
  composerToolbar: ComposerToolbar;
  /**
   * A sent message flies up from the composer into the transcript (src/modules/chat/utils/sendFlight.ts).
   * Off by default; never plays under prefers-reduced-motion.
   */
  sendAnimation: boolean;
};

export const MOBILE_UI_DEFAULTS: MobileUiPreferences = {
  swipeNavigation: true,
  homeRecents: true,
  composerToolbar: 'compact',
  sendAnimation: false,
};

let cachedRaw: unknown;
let cachedValue: MobileUiPreferences = MOBILE_UI_DEFAULTS;

/** The stored values over the defaults; anything not of the default's kind falls back to it. */
export function readMobileUiPreferences(): MobileUiPreferences {
  const raw = readUserPreference<unknown>('mobileUi', null);
  // Same object while the store has not changed, so useSyncExternalStore sees a stable snapshot.
  if (raw === cachedRaw) return cachedValue;
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const next = { ...MOBILE_UI_DEFAULTS };
  if (typeof stored.swipeNavigation === 'boolean') next.swipeNavigation = stored.swipeNavigation;
  if (typeof stored.homeRecents === 'boolean') next.homeRecents = stored.homeRecents;
  if (typeof stored.sendAnimation === 'boolean') next.sendAnimation = stored.sendAnimation;
  if ((COMPOSER_TOOLBARS as readonly unknown[]).includes(stored.composerToolbar)) {
    next.composerToolbar = stored.composerToolbar as ComposerToolbar;
  } else if (stored.compactComposer === false) {
    next.composerToolbar = 'standard';
  }
  cachedRaw = raw;
  cachedValue = next;
  return next;
}

export function writeMobileUiPreference<K extends keyof MobileUiPreferences>(key: K, value: MobileUiPreferences[K]): void {
  const raw = readUserPreference<unknown>('mobileUi', null);
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  writeUserPreference('mobileUi', { ...stored, [key]: value });
}

/** The current values, re-rendering when they change here or arrive from the server. */
export function useMobileUiPreferences(): MobileUiPreferences {
  return useSyncExternalStore(subscribeToUserPreferences, readMobileUiPreferences, readMobileUiPreferences);
}

/** The current values plus a setter; for Settings > MobileUI. */
export function useMobileUiPreference(): [MobileUiPreferences, <K extends keyof MobileUiPreferences>(key: K, value: MobileUiPreferences[K]) => void] {
  const preferences = useMobileUiPreferences();
  const set = useCallback(<K extends keyof MobileUiPreferences>(key: K, value: MobileUiPreferences[K]) => {
    writeMobileUiPreference(key, value);
  }, []);
  return [preferences, set];
}
