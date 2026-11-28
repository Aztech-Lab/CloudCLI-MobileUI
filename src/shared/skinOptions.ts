import { readUserPreference, writeUserPreference } from '@/shared/userSettings';
import { THEMES, themeById, type ThemeId } from '@/themes/registry';
import type { ThemeOption, ThemeOptionValue, ThemeOptionValues } from '@/themes/types';

/**
 * [local] The active theme's option values, as stored and rendered state.
 *
 * A theme declares its options in its definition (src/themes/<id>/index.ts); the
 * Settings tab renders them from the declaration, so a new theme or option needs no
 * UI code. Each option is applied as a `data-skin-<id>="<value>"` attribute on
 * <html>, which the theme's stylesheet reads — the same pattern as `data-skin`
 * itself. Values are stored per theme under the `skinOptions` user preference
 * (`{ otsr: { dotField: 'faint' } }`), so switching themes keeps each one's
 * settings, and index.html applies the mirrored values before React mounts, so
 * there is no flash.
 *
 * Only declared options with a declared value are ever applied or written.
 */

/** `dotField` -> `data-skin-dot-field`; also hard-coded in index.html's boot script. */
export function skinOptionAttribute(optionId: string): string {
  return `data-skin-${optionId.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

function isValidValue(definition: ThemeOption, value: unknown): value is ThemeOptionValue {
  if (definition.kind === 'toggle') return typeof value === 'boolean';
  return typeof value === 'string' && definition.choices.some((choice) => choice.value === value);
}

/**
 * The stored values for `skin`, each falling back to its default when absent or
 * not one of the declared values (an older or newer client, a hand-edited store).
 */
export function readStoredSkinOptions(skin: ThemeId): ThemeOptionValues {
  const all = readUserPreference<unknown>('skinOptions', {});
  const stored = all && typeof all === 'object' && !Array.isArray(all)
    ? (all as Record<string, unknown>)[skin]
    : undefined;
  const values = stored && typeof stored === 'object' && !Array.isArray(stored)
    ? (stored as Record<string, unknown>)
    : {};

  return Object.fromEntries(themeById(skin).options.map((definition) => {
    const value = values[definition.id];
    return [definition.id, isValidValue(definition, value) ? value : definition.default];
  }));
}

/** Writes one option of `skin`, leaving the other themes' options untouched. */
export function writeSkinOption(skin: ThemeId, optionId: string, value: ThemeOptionValue): void {
  const definition = themeById(skin).options.find((candidate) => candidate.id === optionId);
  if (!definition || !isValidValue(definition, value)) return;

  const all = readUserPreference<unknown>('skinOptions', {});
  const previous = all && typeof all === 'object' && !Array.isArray(all) ? (all as Record<string, unknown>) : {};
  const forSkin = previous[skin] && typeof previous[skin] === 'object' ? (previous[skin] as Record<string, unknown>) : {};
  writeUserPreference('skinOptions', { ...previous, [skin]: { ...forSkin, [optionId]: value } });
}

/**
 * Applies the options as attributes. Options of other themes are removed, so a
 * theme switch never leaves a stale attribute behind.
 */
export function applySkinOptions(skin: ThemeId, values: ThemeOptionValues): void {
  if (typeof document === 'undefined') return;
  const html = document.documentElement;

  THEMES.filter((theme) => theme.id !== skin)
    .flatMap((theme) => theme.options)
    .forEach((definition) => html.removeAttribute(skinOptionAttribute(definition.id)));
  themeById(skin).options.forEach((definition) => {
    html.setAttribute(skinOptionAttribute(definition.id), String(values[definition.id] ?? definition.default));
  });
}
