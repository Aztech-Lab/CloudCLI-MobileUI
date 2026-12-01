import { DEFAULT_THEME_ID, STOCK_THEME_ID, THEMES } from './registry';
import type { ThemeDefinition } from './types';

/**
 * [local] What index.html needs from the registry before React mounts
 * (docs/fork/THEMING.md, "The boot script").
 *
 * index.html's boot script applies the stored theme, its options, the `.dark`
 * class and the agent-bubble style in the head, so the first paint is already
 * the right look. Its logic is written in index.html; its data is generated here
 * and inlined by the Vite plugin, in dev and in the build, so it cannot drift from
 * the registry. src/shared/tests/bootScript.dom.test.ts renders index.html with
 * `renderThemeBoot` and checks the script against React's own resolution.
 */

/** Replaced by the boot data as a JSON object literal. */
export const BOOT_DATA_PLACEHOLDER = '__THEME_BOOT_DATA__';

/** Replaced by the first-paint rules, inside a `<style>` in the head. */
export const FIRST_PAINT_PLACEHOLDER = '__THEME_FIRST_PAINT_CSS__';

export type ThemeBootData = {
  /** What an unset or unknown `skin` resolves to. */
  default: string;
  /** The theme that sets no `data-skin` attribute. */
  stock: string;
  themes: Record<string, Pick<ThemeDefinition, 'assistantBubble'> & { darkOnly: boolean; family: string | null }>;
};

export const themeBootData = (): ThemeBootData => ({
  default: DEFAULT_THEME_ID,
  stock: STOCK_THEME_ID,
  themes: Object.fromEntries(THEMES.map((theme) => [
    theme.id,
    { darkOnly: theme.appearance === 'dark-only', assistantBubble: theme.assistantBubble, family: theme.family?.id ?? null },
  ])),
});

/**
 * A theme's dark canvas before the app stylesheet arrives (its `firstPaintDark`),
 * so a black theme does not flash the browser's white between the launch screen
 * and the first styled frame.
 */
export const themeFirstPaintCss = (): string =>
  THEMES.flatMap((theme) => (theme.firstPaintDark === null
    ? []
    : [`html.dark[data-skin="${theme.id}"] { background: ${theme.firstPaintDark}; color-scheme: dark; }`]))
    .join('\n');

/** JSON that is also safe inside an inline `<script>`. */
const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * index.html with the theme data inlined. index.html is build input, so a
 * missing placeholder is an error, not something to skip.
 */
export function renderThemeBoot(html: string): string {
  const replacements: ReadonlyArray<[string, string]> = [
    [BOOT_DATA_PLACEHOLDER, scriptJson(themeBootData())],
    [FIRST_PAINT_PLACEHOLDER, themeFirstPaintCss()],
  ];
  return replacements.reduce((out, [placeholder, value]) => {
    if (!out.includes(placeholder)) throw new Error(`index.html has no ${placeholder} for the theme boot data`);
    return out.replace(placeholder, () => value);
  }, html);
}
