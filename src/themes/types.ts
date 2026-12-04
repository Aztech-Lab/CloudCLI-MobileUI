import type { ComponentType } from 'react';

import type { AssistantBubbleStyle } from '@/shared/assistantBubble';

import type { SidebarLayout, TranscriptLayout } from './chromeLayout';
import type { ComposerLayout } from './composerLayout';

/**
 * [local] What a theme is, as data (docs/fork/THEMING.md, "Themes").
 *
 * Each theme module in src/themes/<id>/ exports one definition; the registry
 * (src/themes/registry.ts) lists them, and the app reads only the registry.
 *
 * This module and everything the registry imports are also bundled into the
 * Vite config (src/themes/vitePlugin.ts), so they use relative imports and
 * `import type` only for app modules.
 */

/** `dark-only`: the theme has no light look, so the light/dark setting is ignored. */
export type ThemeAppearance = 'light-and-dark' | 'dark-only';

export type ThemeOptionChoice = { value: string };

/**
 * A dial the theme exposes for its own signature elements. Settings renders it
 * from this declaration; it is applied as `data-skin-<kebab-id>` on <html>.
 */
export type ThemeOption =
  | { id: string; kind: 'toggle'; default: boolean }
  | { id: string; kind: 'select'; default: string; choices: readonly ThemeOptionChoice[] };

export type ThemeOptionValue = string | boolean;

/** The active theme's option values, keyed by option id. */
export type ThemeOptionValues = Record<string, ThemeOptionValue>;

/**
 * Generated content a theme puts on the page (Aztecan's starfield): a component
 * that SkinProvider renders while the theme is active. It manages its own DOM in
 * an effect and renders nothing.
 */
export type ThemeEffect = ComponentType<{ options: ThemeOptionValues }>;

/**
 * Rules several themes share (docs/fork/THEMING.md, "Theme families"): one stylesheet
 * that keys on `data-skin-family="<id>"` and reads tokens each member theme defines.
 * A member's own stylesheet then holds only its palette and its signature rules.
 */
export type ThemeFamily = {
  /** The `data-skin-family` value; also the folder name under src/themes/families. */
  readonly id: string;
  /** File name of the shared stylesheet in the family's folder. */
  readonly stylesheet: string;
};

export type ThemeDefinition<Id extends string = string> = {
  /** The stored `skin` preference and the `data-skin` value; also the folder name. */
  readonly id: Id;
  /** i18n key (namespace `settings`) of the name shown in the picker. */
  readonly labelKey: string;
  readonly appearance: ThemeAppearance;
  /** The agent-reply bubble for a user who has not chosen one. */
  readonly assistantBubble: AssistantBubbleStyle;
  /** Google Fonts families the stylesheet names; empty for none. */
  readonly webFonts: readonly string[];
  /** The family whose shared rules the theme builds on; null for a standalone theme. */
  readonly family: ThemeFamily | null;
  /** File name of the stylesheet in the theme's folder; null for the stock look. */
  readonly stylesheet: string | null;
  /** The dark canvas colour painted before the app stylesheet arrives; null for the browser's. */
  readonly firstPaintDark: string | null;
  readonly options: readonly ThemeOption[];
  readonly effects: readonly ThemeEffect[];
  /** Where the composer's controls go (docs/fork/COMPOSER_LAYOUT.md). */
  readonly composer: ComposerLayout;
  /** What the sidebar draws besides its lists (docs/fork/THEMING.md, "Theme data"). */
  readonly sidebar: SidebarLayout;
  /** How the transcript draws its messages (docs/fork/THEMING.md, "Theme data"). */
  readonly transcript: TranscriptLayout;
};

/** Keeps the id a literal type, so the registry can derive the union of its ids. */
export const defineTheme = <const Id extends string>(theme: ThemeDefinition<Id>): ThemeDefinition<Id> => theme;

export const defineThemeFamily = (family: ThemeFamily): ThemeFamily => family;
