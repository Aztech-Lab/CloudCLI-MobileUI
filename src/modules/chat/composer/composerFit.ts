import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

/**
 * [local] The composer toolbar's two densities. Full: "Opus 5.5 · High",
 * "Auto Mode", "37% · 4h04m". Compact, for a toolbar that has no room for all
 * of that on one row: the model name alone, the mode's short name, the usage
 * ring alone. The choice follows the room the footer really has, not the
 * viewport: a Duo spanned across both screens, or a laptop with the editor
 * docked beside the chat, leaves the composer as narrow as a phone's.
 */

/** Sub-pixel slack: a toolbar that fits exactly can measure a fraction wider than its footer. */
const FIT_EPSILON = 0.5;

/**
 * Room the full toolbar must spare before it replaces the compact one. That is
 * the clear button the tools gain on the first keystroke (32px plus a 4px gap),
 * so typing never takes back a label that was just shown.
 */
const RETURN_MARGIN = 36;

type FitInput = {
  compact: boolean;
  /** The footer's content-box width. */
  room: number;
  /** Width the toolbar as rendered needs on one row, cut-off text included. */
  needed: number;
  /** How much wider the full toolbar is than the compact one; null while unknown. */
  saving: number | null;
};

/**
 * Whether the toolbar should be compact next. A full toolbar stays full while
 * it fits; a compact one returns to full only when the full one would fit with
 * the margin to spare. A compact toolbar whose saving is unknown tries full, and
 * the next measurement (before paint) takes it back if full does not fit.
 */
export function nextCompact({ compact, room, needed, saving }: FitInput): boolean {
  if (!compact) {
    return needed > room + FIT_EPSILON;
  }
  return saving !== null && needed + saving + RETURN_MARGIN > room + FIT_EPSILON;
}

/** An element's width plus the text it cuts short with an ellipsis. */
const naturalWidth = (element: HTMLElement) =>
  Array.from(element.querySelectorAll<HTMLElement>('*'))
    .filter((child) => getComputedStyle(child).textOverflow === 'ellipsis')
    .reduce((width, child) => width + Math.max(0, child.scrollWidth - child.clientWidth), element.getBoundingClientRect().width);

const footerParts = (footer: HTMLElement | null) => {
  const tools = footer?.querySelector<HTMLElement>(':scope > [data-slot="prompt-input-tools"]');
  const actions = footer?.querySelector<HTMLElement>(':scope > [data-slot="prompt-input-actions"]');
  return footer && tools && actions ? { footer, tools, actions } : null;
};

const contentRoom = (footer: HTMLElement) => {
  const style = getComputedStyle(footer);
  return footer.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
};

/** What went compact, and how wide the full toolbar was for it. */
type Learned = { key: string; fullWidth: number; saving: number | null };

/**
 * Whether the toolbar in `footerRef` is compact. `contentKey` names what sets
 * the full toolbar's width (model, effort, mode): when it changes while compact,
 * the saving learned for the old content no longer holds, so full is tried again.
 */
export function useComposerFit(footerRef: RefObject<HTMLElement | null>, contentKey: string): boolean {
  const [compact, setCompact] = useState(false);
  const learnedRef = useRef<Learned | null>(null);

  const measure = useCallback(() => {
    const parts = footerParts(footerRef.current);
    if (!parts) {
      return;
    }
    const room = contentRoom(parts.footer);
    // A composer in a hidden tab measures zero: keep its last decision.
    if (room <= 0) {
      return;
    }
    const needed = naturalWidth(parts.tools) + naturalWidth(parts.actions);
    const learned = learnedRef.current;

    if (!compact) {
      if (nextCompact({ compact, room, needed, saving: null })) {
        learnedRef.current = { key: contentKey, fullWidth: needed, saving: null };
        setCompact(true);
      }
      return;
    }
    if (learned?.key !== contentKey) {
      setCompact(false);
      return;
    }
    learned.saving ??= Math.max(0, learned.fullWidth - needed);
    if (!nextCompact({ compact, room, needed, saving: learned.saving })) {
      setCompact(false);
    }
  }, [footerRef, compact, contentKey]);

  useLayoutEffect(() => {
    measure();
    const parts = footerParts(footerRef.current);
    if (!parts || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    // The footer changes width with the window, the sidebar and a docked editor;
    // the tools when the clear button appears; the actions when a label changes.
    const observer = new ResizeObserver(() => measure());
    [parts.footer, parts.tools, parts.actions].forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [measure, footerRef]);

  return compact;
}

/** Provided by ChatComposer around its footer. */
export const ComposerCompactContext = createContext(false);

/** Whether the composer toolbar this control sits in is compact. */
export const useComposerCompact = () => useContext(ComposerCompactContext);
