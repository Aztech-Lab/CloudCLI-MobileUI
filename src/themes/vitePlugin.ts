import type { Plugin } from 'vite';

import { renderThemeBoot } from './boot';
import { THEMES } from './registry';

/**
 * [local] The build step of the theme registry, used by vite.config.js.
 *
 * - It inlines the registry's data into index.html's boot script and first-paint
 *   style (src/themes/boot.ts).
 * - It serves `virtual:theme-stylesheets`: one import per registered theme with a
 *   stylesheet, in registry order, each theme's family stylesheet just before its
 *   first member. src/main.tsx imports it after the app's CSS and KaTeX, so every
 *   theme stylesheet is bundled statically (it applies before the first paint) and
 *   layered over the whole app, and a member's own rules come after the family's.
 */

const STYLESHEETS_MODULE_ID = 'virtual:theme-stylesheets';
const RESOLVED_STYLESHEETS_MODULE_ID = `\0${STYLESHEETS_MODULE_ID}`;

/** The stylesheets in cascade order: registry order, a family's just before its first member. */
export const themeStylesheetPaths = (): string[] => {
  const paths = THEMES.flatMap((theme) => [
    ...(theme.family === null ? [] : [`/src/themes/families/${theme.family.id}/${theme.family.stylesheet}`]),
    ...(theme.stylesheet === null ? [] : [`/src/themes/${theme.id}/${theme.stylesheet}`]),
  ]);
  return [...new Set(paths)];
};

/** The generated module: the theme stylesheets as root-relative imports. */
export const themeStylesheetsModule = (): string =>
  themeStylesheetPaths().map((path) => `import '${path}';`).join('\n');

export function themesPlugin(): Plugin {
  return {
    name: 'cloudcli-themes',
    transformIndexHtml: { order: 'pre', handler: renderThemeBoot },
    resolveId: (id) => (id === STYLESHEETS_MODULE_ID ? RESOLVED_STYLESHEETS_MODULE_ID : null),
    load: (id) => (id === RESOLVED_STYLESHEETS_MODULE_ID ? themeStylesheetsModule() : null),
  };
}
