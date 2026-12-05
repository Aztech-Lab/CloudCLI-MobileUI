import { useEffect } from 'react';

/**
 * Less than this between the layout and visual viewports is never a keyboard:
 * a home-screen app back from the background reports a status-bar-sized gap,
 * and Safari's own bars come and go. A keyboard is taller.
 */
const KEYBOARD_MIN_PX = 120;

/**
 * [local] How long after a resize the gap is read again, once a frame. iOS can fire
 * visualViewport's resize once midway through a fold, an unfold or a rotation, with
 * innerHeight and visualViewport.height taken at different moments; read only then, the
 * gap looked like a keyboard, the fixed shell was lifted by it to nearly zero height, and
 * the screen stayed blank until the app was backgrounded (the Duo's unfold). Re-reading
 * until the transition is over lands on the settled values.
 */
const SETTLE_MS = 600;

/**
 * Keeps the fixed workspace shell above the virtual keyboard in iOS Safari:
 * on each visualViewport resize, the shell is lifted by what the keyboard
 * covers. Nothing else: iOS pans and restores the page itself, and fighting it
 * (undoing pans, tracking focus) is what once hid the keyboard and made the
 * app jump. [local] The same reading is repeated for SETTLE_MS after each resize
 * (of the visual viewport or of the window, which follows a fold or a rotation),
 * so a reading taken mid-transition never stays.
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

    let frame = 0;
    let settleUntil = 0;
    const settle = () => {
      update();
      settleUntil = performance.now() + SETTLE_MS;
      if (frame) return;
      const reread = () => {
        update();
        frame = performance.now() < settleUntil ? requestAnimationFrame(reread) : 0;
      };
      frame = requestAnimationFrame(reread);
    };

    visualViewport.addEventListener('resize', settle);
    window.addEventListener('resize', settle);
    update();
    return () => {
      visualViewport.removeEventListener('resize', settle);
      window.removeEventListener('resize', settle);
      cancelAnimationFrame(frame);
      document.documentElement.removeAttribute('data-keyboard-open');
    };
  }, []);
}
