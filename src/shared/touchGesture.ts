/**
 * [local] What every touch gesture of the app shares (docs/fork/GESTURES.md): one finger
 * tracked from landing to lifting, sampled the same way, and the first-move axis rule
 * that keeps the gestures out of each other's way. The gestures themselves (tab swipe,
 * drawer swipe-close, pull to refresh) are pure state machines fed by these.
 */

export type TouchPoint = { x: number; y: number };
/** A touch point at a moment: client px, and `performance.now()` ms. */
export type TouchSample = TouchPoint & { t: number };

export const sampleTouch = (touch: Touch): TouchSample => ({ x: touch.clientX, y: touch.clientY, t: performance.now() });

/** Which way a movement mostly goes, as the finger moves (a finger moving down is 'down'). */
export type TouchDirection = 'up' | 'down' | 'left' | 'right';

/**
 * The axis rule, decided on the first move: the larger component wins and vertical wins a
 * tie; null when the finger has not moved. Each gesture claims one direction, so no two
 * gestures can claim the same first move.
 */
export function dominantDirection(from: TouchPoint, to: TouchPoint): TouchDirection | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return null;
  if (Math.abs(dy) >= Math.abs(dx)) return dy > 0 ? 'down' : 'up';
  return dx < 0 ? 'left' : 'right';
}

/** One finger's life on an element. */
export type SingleTouchHandlers = {
  /** One finger landed. */
  start: (sample: TouchSample, event: TouchEvent) => void;
  /** It moved. Optional: a gesture decided at release needs no moves. */
  move?: (sample: TouchSample, event: TouchEvent) => void;
  /** It lifted; `sample` is where. */
  end: (sample: TouchSample, event: TouchEvent) => void;
  /** The touch ended without a release: a second finger landed, or the system took it (a call, the app switcher). */
  cancel: () => void;
};

type ListenOptions = {
  /**
   * The gesture may claim the touch: `move` and `end` can call `preventDefault()` (keep a
   * list from scrolling under a drag, swallow the click after a tap). Their listeners are
   * then non-passive; otherwise all four are passive, and never delay a scroll.
   */
  claimsTouch: boolean;
};

/**
 * Feeds one finger's touches on `element` to `handlers`. A second finger ends the touch
 * through `cancel`, and nothing more is reported until every finger has lifted and a new
 * one lands. Returns the function that removes the listeners.
 */
export function listenToSingleTouch(element: HTMLElement, handlers: SingleTouchHandlers, { claimsTouch }: ListenOptions): () => void {
  let tracking = false;
  const abort = () => {
    tracking = false;
    handlers.cancel();
  };

  const onStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      if (tracking) abort();
      return;
    }
    tracking = true;
    handlers.start(sampleTouch(event.touches[0]), event);
  };
  const onMove = (event: TouchEvent) => {
    if (!tracking) return;
    if (event.touches.length !== 1) abort();
    else handlers.move?.(sampleTouch(event.touches[0]), event);
  };
  const onEnd = (event: TouchEvent) => {
    if (!tracking) return;
    tracking = false;
    handlers.end(sampleTouch(event.changedTouches[0]), event);
  };
  const onCancel = () => {
    if (tracking) abort();
  };

  const passive = { passive: true };
  const claiming = { passive: !claimsTouch };
  element.addEventListener('touchstart', onStart, passive);
  element.addEventListener('touchmove', onMove, claiming);
  element.addEventListener('touchend', onEnd, claiming);
  element.addEventListener('touchcancel', onCancel, passive);
  return () => {
    element.removeEventListener('touchstart', onStart);
    element.removeEventListener('touchmove', onMove);
    element.removeEventListener('touchend', onEnd);
    element.removeEventListener('touchcancel', onCancel);
  };
}
