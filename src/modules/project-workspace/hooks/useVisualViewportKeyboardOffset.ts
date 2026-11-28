import { useEffect } from 'react';

/**
 * Less than this between the layout and visual viewports is never a keyboard:
 * iOS reports a status-bar-sized difference when a home-screen app comes back
 * from the background, and the bars of Safari itself come and go. A keyboard,
 * even a hardware one's accessory bar, is taller.
 */
const KEYBOARD_MIN_PX = 120;

const isTyping = () => {
  const focused = document.activeElement;
  return focused instanceof HTMLElement
    && (focused.isContentEditable || focused.tagName === 'TEXTAREA' || focused.tagName === 'INPUT');
};

/**
 * Keeps the fixed workspace shell above the virtual keyboard in iOS Safari.
 *
 * Two rules, each fixing a bug:
 * - The shell is lifted by all the keyboard covers (layout viewport height
 *   minus visual viewport height), and only while something is being typed
 *   into. A home-screen app back from the background reports a status-bar-sized
 *   gap with nothing focused; read as a keyboard it left a blank strip at the
 *   bottom.
 * - The page itself never stays panned. iOS pans the visual viewport to show a
 *   focused field, and again whenever a drag chains out of a scroller while the
 *   keyboard is up. The shell is fixed to the layout viewport, so any pan pushes
 *   its top off screen; it is undone at once. The lift does not depend on the
 *   pan, so a drag cannot make the app jump (it once subtracted the pan, which
 *   left the composer half under the keyboard and moved the shell on every
 *   scroll event).
 */
export function useVisualViewportKeyboardOffset() {
  useEffect(() => {
    const visualViewport = window.visualViewport;
    if (!visualViewport) {
      return undefined;
    }

    const update = () => {
      const covered = window.innerHeight - visualViewport.height;
      const keyboardHeight = isTyping() && covered >= KEYBOARD_MIN_PX ? Math.round(covered) : 0;
      document.documentElement.style.setProperty('--keyboard-height', `${keyboardHeight}px`);
      if (visualViewport.offsetTop > 0 || window.scrollY > 0) {
        window.scrollTo(0, 0);
      }
    };

    const viewportEvents = ['resize', 'scroll'] as const;
    const documentEvents = ['focusin', 'focusout', 'visibilitychange'] as const;
    viewportEvents.forEach((name) => visualViewport.addEventListener(name, update));
    documentEvents.forEach((name) => document.addEventListener(name, update));
    window.addEventListener('pageshow', update);
    update();
    return () => {
      viewportEvents.forEach((name) => visualViewport.removeEventListener(name, update));
      documentEvents.forEach((name) => document.removeEventListener(name, update));
      window.removeEventListener('pageshow', update);
    };
  }, []);
}
