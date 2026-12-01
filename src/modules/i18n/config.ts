/**
 * i18n Configuration
 *
 * Configures i18next for internationalization support.
 * Features:
 * - English bundled; every other language fetched when it becomes the language
 * - Language detection from localStorage
 * - Fallback to English for missing translations
 */

import i18n from 'i18next';
import type { BackendModule, ResourceKey } from 'i18next';
import { initReactI18next } from 'react-i18next';

// Import supported languages configuration
import { languages } from '@/modules/i18n/languages';
import {
  readUserPreference,
  subscribeToUserPreferences,
  writeUserPreference,
} from '@/shared/userSettings';

// The chosen language lives in auth.db so it follows the user between devices.
// It is read synchronously from the preference mirror because i18n has to be
// configured at module load, long before any request could resolve.
const getSavedLanguage = (): string => {
  const saved = readUserPreference<string | null>('userLanguage', null);
  // Validate that the saved language is supported
  if (saved && languages.some(lang => lang.value === saved)) {
    return saved;
  }
  return 'en';
};

/** A glob key, `./locales/<language>/<namespace>.json`, as [language, namespace]. */
const localeKey = (file: string): [string, string] => {
  const [, , language, fileName] = file.split('/');
  return [language, fileName.slice(0, -'.json'.length)];
};

// [local] English is the fallback for every missing key, so it is bundled with the app. Every
// other language is a chunk of its own (vite.config.js), fetched only when it becomes the
// language: shipping all fifteen inside the main chunk made about a third of the JavaScript
// parsed on every launch translations nobody reads (docs/fork/LAUNCH.md). The file list is
// the directory itself, so a namespace file is registered by adding it.
const english: Record<string, ResourceKey> = Object.fromEntries(
  Object.entries(import.meta.glob<ResourceKey>('./locales/en/*.json', { eager: true, import: 'default' }))
    .map(([file, bundle]) => [localeKey(file)[1], bundle]),
);
const otherLocales = new Map(
  Object.entries(import.meta.glob<ResourceKey>(['./locales/*/*.json', '!./locales/en/*.json'], { import: 'default' }))
    .map(([file, load]) => [localeKey(file).join(':'), load]),
);

/** An i18next backend over those chunks. A namespace a language has no file for is empty: English shows. */
const localeChunks: BackendModule = {
  type: 'backend',
  init: () => {},
  read: (language, namespace, callback) => {
    const load = otherLocales.get(`${language}:${namespace}`);
    if (!load) {
      callback(null, {});
      return;
    }
    load().then((bundle) => callback(null, bundle), (error: Error) => callback(error, null));
  },
};

/**
 * Resolves once the saved language is ready to render: at once for English, after its chunk
 * for any other. main.tsx mounts the app after it, so the first frame is already translated.
 */
export const i18nReady = i18n
  .use(localeChunks)
  .use(initReactI18next) // Pass i18n instance to react-i18next
  .init({
    resources: { en: english },
    // Other languages come from the backend above.
    partialBundledLanguages: true,

    // Default language
    lng: getSavedLanguage(),

    // Fallback language when a translation is missing
    fallbackLng: 'en',

    // Enable debug mode in development (logs missing keys to console)
    debug: false,

    // Namespaces: one per English file
    ns: Object.keys(english),
    defaultNS: 'common',

    // Key separator for nested keys (default: '.')
    keySeparator: '.',

    // Namespace separator (default: ':')
    nsSeparator: ':',

    // Save missing translations (disabled - requires manual review)
    saveMissing: false,

    // Interpolation settings
    interpolation: {
      escapeValue: false, // React already escapes values
    },

    // React-specific settings
    react: {
      useSuspense: true, // Use Suspense for lazy-loading
      bindI18n: 'languageChanged', // Re-render on language change
      bindI18nStore: false, // Don't re-render on resource changes
    },
  });

/** `<html lang>` follows the interface language: the browser picks CJK glyphs and line breaks by it. */
const applyDocumentLanguage = (lng: string): void => {
  document.documentElement.lang = lng;
};
applyDocumentLanguage(getSavedLanguage());

// Save language preference when it changes
i18n.on('languageChanged', (lng: string) => {
  writeUserPreference('userLanguage', lng);
  applyDocumentLanguage(lng);
});

// A language chosen on another device arrives with the hydrated preferences,
// after i18n was already initialized with whatever the mirror held.
subscribeToUserPreferences(() => {
  const saved = readUserPreference<string | null>('userLanguage', null);
  if (saved && saved !== i18n.language && languages.some(lang => lang.value === saved)) {
    void i18n.changeLanguage(saved);
  }
});

export default i18n;
