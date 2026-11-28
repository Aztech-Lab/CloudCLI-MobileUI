import { useEffect } from 'react';

/**
 * Less than this between the layout and visual viewports is never a keyboard:
 * a home-screen app back from the background reports a status-bar-sized gap,
 * and Safari's own bars come and go. A keyboard is taller.
 */
const KEYBOARD_MIN_PX = 120;

/**
 * Keeps the fixed workspace shell above the virtual keyboard in iOS Safari:
 * on each visualViewport resize, the shell is lifted by what the keyboard
 * covers. Nothing else: iOS pans and restores the page itself, and fighting it
 * (undoing pans, tracking focus) is what once hid the keyboard and made the
 * app jump.
 */
export function useVisualViewportKeyboardOffset() {
  useEffect(() => {
    const visualViewport = window.visualViewport;
    if (!visualViewport) {
      return undefined;
    }

    const update = () => {
      const covered = window.innerHeight - visualViewport.height;
      const keyboardHeight = covered >= KEYBOARD_MIN_PX ? Math.round(covered) : 0;
      document.documentElement.style.setProperty('--keyboard-height', `${keyboardHeight}px`);
      // For layouts that give the keyboard's room back (the transcript's top bar drops Export).
      document.documentElement.toggleAttribute('data-keyboard-open', keyboardHeight > 0);
    };

    visualViewport.addEventListener('resize', update);
    update();
    return () => {
      visualViewport.removeEventListener('resize', update);
      document.documentElement.removeAttribute('data-keyboard-open');
    };
  }, []);
}
