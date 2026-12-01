import { defineThemeFamily } from '../../types';

/**
 * [local] The night family: the shared structure of the dark-only themes drawn by hairlines on a
 * black canvas (BP Night, Volt). `night.css` holds every rule that reshapes the app (layout,
 * type, touch targets, motion, the transcript, the composer, the sidebar) and reads the `--n-*`
 * tokens; each member's stylesheet defines those tokens (its palette) and adds its signature
 * rules (docs/fork/THEMING.md, "Theme families").
 */
export const nightFamily = defineThemeFamily({
  id: 'night',
  stylesheet: 'night.css',
});
