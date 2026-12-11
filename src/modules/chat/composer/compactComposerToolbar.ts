// [local] Layouts of the composer toolbar (Settings > MobileUI > Composer toolbar).

/**
 * Tailwind classes for the compact phone toolbar. Below `sm` the footer never
 * wraps; the actions that moved into the "more" menu are hidden from the row,
 * and the model menu gives up width (its label truncates) before anything can
 * overflow. From `sm` up nothing changes.
 */
export const COMPACT_COMPOSER_CLASSES = {
  /** On the footer, next to the upstream `flex-wrap`. */
  footer: 'max-sm:flex-nowrap max-sm:gap-x-1',
  /** On the right-hand group (schedule, model, permission, send), which upstream keeps `shrink-0`. */
  controls: 'max-sm:min-w-0 max-sm:shrink',
  /** Around an action that the "more" menu offers on phones. */
  phoneHidden: 'contents max-sm:hidden',
  /** Around the model menu, so its trigger can shrink and truncate instead of wrapping the row. */
  modelSlot: 'contents max-sm:flex max-sm:min-w-0 max-sm:empty:hidden max-sm:[&>button]:min-w-11 max-sm:[&>button]:shrink',
} as const;

/**
 * Tailwind classes for the one-row toolbar (the BP Night layout, on every screen width):
 * the footer never wraps, and the model menu gives up width (its label truncates; the
 * mode pill drops its name on its own) before the row can overflow; icon buttons, the
 * token count and send keep their size.
 */
export const ONE_ROW_COMPOSER_CLASSES = {
  /** On the footer, in place of the upstream `flex-wrap`. */
  footer: 'flex-nowrap gap-x-1.5',
  /** On the left-hand tools. */
  tools: 'shrink-0',
  /** On the right-hand group (model, mode, tokens, send). */
  controls: 'min-w-0 shrink',
  /** Around the model menu, so its trigger can shrink and truncate. */
  pillSlot: 'flex min-w-0 shrink empty:hidden [&>button]:min-w-11 [&>button]:shrink',
} as const;
