/**
 * [local] Where a theme puts the composer's controls (docs/fork/COMPOSER_LAYOUT.md).
 *
 * The composer renders each action from one table, in the order the active theme
 * declares here, so a theme never reorders or hides controls in CSS. Its stylesheet
 * only styles them.
 *
 * Bundled into the Vite config with the registry (see types.ts): no app imports.
 */

/** Every control of the composer's toolbar except the send key, which always ends the row. */
export const COMPOSER_ACTIONS = [
  'attach',
  'voice',
  'clearContext',
  'commands',
  'clearInput',
  'schedule',
  'model',
  'mode',
  'planUsage',
] as const;

export type ComposerAction = (typeof COMPOSER_ACTIONS)[number];

/** The actions that also have a menu-row form, so a theme may put them in the send key's hold menu. */
export const SEND_MENU_ACTIONS = ['schedule', 'clearContext'] as const satisfies readonly ComposerAction[];

export type SendMenuAction = (typeof SEND_MENU_ACTIONS)[number];

/**
 * A theme's composer toolbar. Every action is placed exactly once, in one of the
 * three places (registry.test.ts checks it); an action that is unavailable at the
 * moment (no voice service, no clearable session) is simply not drawn.
 */
export type ComposerLayout = {
  /** The cluster at the start of the row, in order. */
  readonly start: readonly ComposerAction[];
  /** The cluster at the end of the row, in order, before the send key. */
  readonly end: readonly ComposerAction[];
  /** Rows of the send key's hold menu (a long-press or right-click on it), in order. */
  readonly sendMenu: readonly SendMenuAction[];
  /** Whether the "Enter to send" caption shows under the row on large screens. */
  readonly submitHint: boolean;
};

export const defineComposerLayout = (layout: ComposerLayout): ComposerLayout => layout;
