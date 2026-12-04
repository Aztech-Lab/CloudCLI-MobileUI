import type { SidebarLayout, TranscriptLayout } from '../../chromeLayout';
import { defineComposerLayout } from '../../composerLayout';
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

/**
 * The night family's composer: one flat row like the CLI status line, tools at the start
 * (attach, commands, voice, clear input) and the model, mode and plan usage pills before the
 * send key. Schedule and Clear context sit in the send key's hold menu, so the row fits the
 * 5.4" outer screen; no send hint (docs/fork/COMPOSER_LAYOUT.md).
 */
export const NIGHT_COMPOSER_LAYOUT = defineComposerLayout({
  start: ['attach', 'commands', 'voice', 'clearInput'],
  end: ['model', 'mode', 'planUsage'],
  sendMenu: ['schedule', 'clearContext'],
  submitHint: false,
});

/** The night sidebar: the lists and Settings only, no links out to the project. */
export const NIGHT_SIDEBAR_LAYOUT: SidebarLayout = { projectLinks: false };

/** The night transcript: no avatars, neither yours nor the agent's; its name says who speaks. */
export const NIGHT_TRANSCRIPT_LAYOUT: TranscriptLayout = { avatars: false };
