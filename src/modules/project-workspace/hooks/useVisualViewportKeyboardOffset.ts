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
 * What the keyboard covers is the layout viewport below the visual one —
 * including how far iOS panned the page to show the focused field — and it
 * only counts while something is being typed into. Without those two rules a
 * home-screen app back from the background read the status bar's height as a
 * keyboard and lifted the whole app, leaving a blank strip at the bottom.
 * Once there is no keyboard, a page iOS left panned (it does not always reset
 * visualViewport.offsetTop after the keyboard closes) is put back.
 */
export function useVisualViewportKeyboardOffset() {
  useEffect(() => {
    const visualViewport = window.visualViewport;
    if (!visualViewport) {
      return undefined;
    }

    const updateKeyboardHeight = () => {
      const covered = window.innerHeight - visualViewport.height - visualViewport.offsetTop;
      const keyboardHeight = isTyping() && covered >= KEYBOARD_MIN_PX ? Math.round(covered) : 0;
      document.documentElement.style.setProperty('--keyboard-height', `${keyboardHeight}px`);
      if (keyboardHeight === 0 && visualViewport.offsetTop > 0) {
        window.scrollTo(0, 0);
      }
    };

    visualViewport.addEventListener('resize', updateKeyboardHeight);
    visualViewport.addEventListener('scroll', updateKeyboardHeight);
    document.addEventListener('focusin', updateKeyboardHeight);
    document.addEventListener('focusout', updateKeyboardHeight);
    document.addEventListener('visibilitychange', updateKeyboardHeight);
    window.addEventListener('pageshow', updateKeyboardHeight);
    updateKeyboardHeight();
    return () => {
      visualViewport.removeEventListener('resize', updateKeyboardHeight);
      visualViewport.removeEventListener('scroll', updateKeyboardHeight);
      document.removeEventListener('focusin', updateKeyboardHeight);
      document.removeEventListener('focusout', updateKeyboardHeight);
      document.removeEventListener('visibilitychange', updateKeyboardHeight);
      window.removeEventListener('pageshow', updateKeyboardHeight);
    };
  }, []);
}
