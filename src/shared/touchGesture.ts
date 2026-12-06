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

/**
 * A finger that never strays further than this from where it landed is a tap, whatever a
 * gesture made of its moves (UIKit's tap allowance is about the same).
 */
export const TAP_SLOP_PX = 10;

const distance = (from: TouchPoint, to: TouchPoint) => Math.hypot(to.x - from.x, to.y - from.y);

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
 * The click a claimed tap would have produced. A touch whose move had its default
 * prevented sends no click (Touch Events spec; WebKit follows it), so a gesture that
 * claimed a finger's first few pixels of jitter (the pull, the drawer) would swallow the
 * tap. It is sent here instead, to what the finger landed on, and the touchend's default
 * is prevented so a browser that would still send its own does not send a second.
 */
function replayTap(target: EventTarget | null, at: TouchPoint) {
  if (!(target instanceof Element)) return;
  (target.closest('input, textarea, select, [contenteditable="true"]') as HTMLElement | null)?.focus();
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: at.x, clientY: at.y }));
}

/**
 * Feeds one finger's touches on `element` to `handlers`. A second finger ends the touch
 * through `cancel`, and nothing more is reported until every finger has lifted and a new
 * one lands. A tap (within TAP_SLOP_PX) still clicks when a gesture claimed its moves;
 * see replayTap. Returns the function that removes the listeners.
 */
export function listenToSingleTouch(element: HTMLElement, handlers: SingleTouchHandlers, { claimsTouch }: ListenOptions): () => void {
  let tracking = false;
  /** Where the finger landed, what it landed on, and whether the touch is still a tap. */
  let touch: { origin: TouchSample; target: EventTarget | null; strayed: boolean; claimed: boolean } | null = null;
  const abort = () => {
    tracking = false;
    touch = null;
    handlers.cancel();
  };

  const onStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      if (tracking) abort();
      return;
    }
    tracking = true;
    const origin = sampleTouch(event.touches[0]);
    touch = { origin, target: event.target, strayed: false, claimed: false };
    handlers.start(origin, event);
  };
  const onMove = (event: TouchEvent) => {
    if (!tracking || !touch) return;
    if (event.touches.length !== 1) {
      abort();
      return;
    }
    const sample = sampleTouch(event.touches[0]);
    touch.strayed ||= distance(touch.origin, sample) > TAP_SLOP_PX;
    handlers.move?.(sample, event);
    touch.claimed ||= event.defaultPrevented;
  };
  const onEnd = (event: TouchEvent) => {
    if (!tracking || !touch) return;
    tracking = false;
    const { origin, target, claimed } = touch;
    const sample = sampleTouch(event.changedTouches[0]);
    const isTap = !touch.strayed && distance(origin, sample) <= TAP_SLOP_PX;
    touch = null;
    handlers.end(sample, event);
    // The gesture's own release may have claimed the end (the drawer's tap on its dim).
    if (claimed && isTap && event.cancelable && !event.defaultPrevented) {
      event.preventDefault();
      replayTap(target, sample);
    }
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
