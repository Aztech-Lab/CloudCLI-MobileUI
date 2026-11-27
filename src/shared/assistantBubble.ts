import { readStoredSkin, type SkinId } from '@/shared/skin';
import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

/**
 * [local] How the agent's spoken replies are framed in the transcript: no bubble,
 * a translucent one, or a solid one. Stored as the `assistantBubble` user
 * preference, so it follows the user like the theme, and applied as
 * `data-assistant-bubble` on <html>, which the stylesheet keys on (src/index.css,
 * `.chat-assistant-bubble`). Solid is the stock look and sets no attribute, so the
 * unthemed stylesheet needs no selector; index.html applies the mirrored value
 * before React mounts so a reload never flashes the other style.
 *
 * A user who never chose a style gets the active skin's (SKIN_ASSISTANT_BUBBLE).
 */

export const ASSISTANT_BUBBLE_STYLES = ['off', 'translucent', 'solid'] as const;

export type AssistantBubbleStyle = (typeof ASSISTANT_BUBBLE_STYLES)[number];

/** The style the bubble's own classes draw; applied by removing the attribute. */
export const STOCK_ASSISTANT_BUBBLE: AssistantBubbleStyle = 'solid';

/**
 * Each skin's style for a user who has not chosen one. Night is drawn without a
 * bubble: its replies sit on the black canvas. Mirrored in index.html's boot script.
 */
export const SKIN_ASSISTANT_BUBBLE: Record<SkinId, AssistantBubbleStyle> = {
  night: 'off',
  default: 'solid',
  otsr: 'solid',
  aztecan: 'solid',
};

/** The `<html>` attribute the stylesheet keys on; also set by index.html. */
export const ASSISTANT_BUBBLE_ATTRIBUTE = 'data-assistant-bubble';

export function isAssistantBubbleStyle(value: unknown): value is AssistantBubbleStyle {
  return typeof value === 'string' && (ASSISTANT_BUBBLE_STYLES as readonly string[]).includes(value);
}

/** The stored style, or the active skin's for an absent or unknown value. */
export function readStoredAssistantBubble(): AssistantBubbleStyle {
  const skinStyle = SKIN_ASSISTANT_BUBBLE[readStoredSkin()];
  const stored = readUserPreference<unknown>('assistantBubble', skinStyle);
  return isAssistantBubbleStyle(stored) ? stored : skinStyle;
}

/** Applies the style to the document; the stock style removes the attribute. */
export function applyAssistantBubble(style: AssistantBubbleStyle): void {
  if (typeof document === 'undefined') return;
  if (style === STOCK_ASSISTANT_BUBBLE) {
    document.documentElement.removeAttribute(ASSISTANT_BUBBLE_ATTRIBUTE);
  } else {
    document.documentElement.setAttribute(ASSISTANT_BUBBLE_ATTRIBUTE, style);
  }
}

export function writeAssistantBubble(style: AssistantBubbleStyle): void {
  writeUserPreference('assistantBubble', style);
}
