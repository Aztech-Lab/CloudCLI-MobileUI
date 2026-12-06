/**
 * [local] What a touch landed on, for the workspace's touch gestures (docs/fork/GESTURES.md):
 * the swipe between tabs and the drawer's swipe to close. Both read it once, at
 * touchstart, because by the time the gesture is decided a drag may already have
 * scrolled what is under the finger.
 */

/** Which way a horizontal gesture goes: a finger moving left reveals what is to the right ('next'). */
export type SwipeDirection = 'next' | 'previous';

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** Ancestors that keep every touch for themselves, whatever its direction. */
const TOUCH_KEEPERS: ReadonlyArray<(element: Element, style: CSSStyleDeclaration) => boolean> = [
  (element) => EDITABLE_TAGS.has(element.tagName),
  (element) => element instanceof HTMLElement && element.isContentEditable,
  (element) => element.hasAttribute('data-no-swipe-nav'),
  (_element, style) => style.position === 'fixed',
];

/** A horizontal scroller under the finger, as it was when the finger landed. */
export type ScrollerSnapshot = {
  element: Element;
  scrollLeft: number;
  /** Whether a finger moving in that direction would scroll it. */
  canScroll: Record<SwipeDirection, boolean>;
};

function ancestorsBelow(target: EventTarget | null, container: Element): Element[] {
  const path: Element[] = [];
  for (let element = target instanceof Element ? target : null; element && element !== container; element = element.parentElement) {
    path.push(element);
  }
  return path;
}

function isHorizontalScroller(element: Element, style: CSSStyleDeclaration): boolean {
  return (style.overflowX === 'auto' || style.overflowX === 'scroll')
    && element.scrollWidth > element.clientWidth + 1;
}

function snapshotScroller(element: Element): ScrollerSnapshot {
  const { scrollLeft, clientWidth, scrollWidth } = element;
  return {
    element,
    scrollLeft,
    // Finger moving left scrolls content towards its right end, and vice versa.
    canScroll: {
      next: scrollLeft + clientWidth < scrollWidth - 1,
      previous: scrollLeft > 1,
    },
  };
}

/**
 * Inspects what a touch landed on, between `target` and `container` (the container
 * itself excluded). Returns null when an ancestor keeps every touch (inputs, editable
 * content, `[data-no-swipe-nav]`, fixed overlays); otherwise the horizontal scrollers
 * under the finger, snapshotted now.
 */
export function inspectTouchTarget(target: EventTarget | null, container: Element): ScrollerSnapshot[] | null {
  const path = ancestorsBelow(target, container).map((element) => ({ element, style: window.getComputedStyle(element) }));
  if (path.some(({ element, style }) => TOUCH_KEEPERS.some((keeps) => keeps(element, style)))) return null;
  return path
    .filter(({ element, style }) => isHorizontalScroller(element, style))
    .map(({ element }) => snapshotScroller(element));
}

/**
 * Whether a horizontal gesture in `direction` belongs to one of the scrollers under the
 * finger: one that could scroll that way when the finger landed, or one that moved.
 */
export function scrollersKeepSwipe(scrollers: readonly ScrollerSnapshot[], direction: SwipeDirection): boolean {
  return scrollers.some((scroller) => scroller.canScroll[direction]
    || Math.abs(scroller.element.scrollLeft - scroller.scrollLeft) > 1);
}

/** A drag that selected text was a selection, not a gesture. */
export function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
}

/**
 * Holds still the vertical scrollers between `target` and `container` (the transcript) while
 * a sideways drag owns the touch, and returns the function that lets them scroll again. The
 * drag listens passively, so it cannot prevent the scroll; without this, the vertical part
 * of a sideways drag would scroll the transcript under the drawer. Switching overflow off
 * also stops a scroll already under way (iOS included).
 */
export function holdVerticalScrollers(target: EventTarget | null, container: Element): () => void {
  const held = ancestorsBelow(target, container)
    .filter((element): element is HTMLElement => element instanceof HTMLElement)
    .filter((element) => {
      const { overflowY } = window.getComputedStyle(element);
      return (overflowY === 'auto' || overflowY === 'scroll') && element.scrollHeight > element.clientHeight + 1;
    });
  held.forEach((element) => {
    element.style.overflowY = 'hidden';
  });
  return () => held.forEach((element) => {
    element.style.overflowY = '';
  });
}
