import { useEffect, useRef } from 'react';

import type { AppTab } from '@/shared/types';

/**
 * [local] Mobile swipe navigation between workspace tabs.
 *
 * A horizontal swipe anywhere in the workspace content switches tabs: finger moving
 * left goes to the next tab (to the right in the tab strip), finger moving right goes
 * to the previous one, and on the first tab it opens the menu drawer instead.
 *
 * It deliberately stays out of the way of everything else:
 * - touches that start next to the left/right screen edge belong to the system
 *   (iOS back gesture), so they are ignored;
 * - content that scrolls horizontally scrolls first: a swipe only switches tabs when
 *   every horizontal scroller under the finger was already at its end in that
 *   direction when the finger landed, and none of them moved during the gesture;
 * - text inputs, editable content, fixed overlays and `[data-no-swipe-nav]` subtrees
 *   (code blocks, tables and diffs, where a sideways drag is meant for the content)
 *   are never treated as a swipe;
 * - an active text selection, a mostly vertical or slow drag, or a second finger
 *   cancels the gesture.
 */

/** Touches starting this close to the left/right screen edge are left to the OS. */
export const SWIPE_EDGE_GUARD_PX = 24;
/** Minimum horizontal travel, in px, and as a fraction of the container width. */
export const SWIPE_MIN_DISTANCE_PX = 56;
export const SWIPE_MIN_DISTANCE_RATIO = 0.12;
/** Horizontal travel must exceed vertical travel by this factor. */
export const SWIPE_DIRECTION_RATIO = 1.8;
/** Longer presses are drags/selections, not swipes. */
export const SWIPE_MAX_DURATION_MS = 900;

export type SwipeDirection = 'next' | 'previous';

export type SwipeAction =
  | { type: 'tab'; tab: AppTab }
  | { type: 'menu' };

/**
 * What a completed swipe in `direction` should do from `activeTab`. With no tabs
 * (the home screen, before a project is chosen) swiping back opens the menu and
 * swiping forward does nothing.
 */
export function resolveSwipeAction(
  tabIds: readonly AppTab[],
  activeTab: AppTab,
  direction: SwipeDirection,
): SwipeAction | null {
  if (tabIds.length === 0) return direction === 'previous' ? { type: 'menu' } : null;

  const index = tabIds.indexOf(activeTab);
  if (index === -1) return null;

  if (direction === 'next') {
    const nextTab = tabIds[index + 1];
    return nextTab ? { type: 'tab', tab: nextTab } : null;
  }

  if (index === 0) return { type: 'menu' };
  return { type: 'tab', tab: tabIds[index - 1] };
}

/** Classifies a finished touch movement, or returns null when it is not a swipe. */
export function classifySwipe(
  dx: number,
  dy: number,
  durationMs: number,
  containerWidth: number,
): SwipeDirection | null {
  const minDistance = Math.max(SWIPE_MIN_DISTANCE_PX, containerWidth * SWIPE_MIN_DISTANCE_RATIO);
  if (durationMs > SWIPE_MAX_DURATION_MS) return null;
  if (Math.abs(dx) < minDistance) return null;
  if (Math.abs(dx) < Math.abs(dy) * SWIPE_DIRECTION_RATIO) return null;
  // Finger moving left reveals what is to the right: the next tab.
  return dx < 0 ? 'next' : 'previous';
}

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
 * Inspects what a touch landed on, between `target` and `container`. Returns null when
 * an ancestor keeps every touch (inputs, editable content, `[data-no-swipe-nav]`, fixed
 * overlays); otherwise the horizontal scrollers under the finger, snapshotted now: by
 * touchend a drag may already have scrolled one of them to its end.
 */
export function inspectTouchTarget(target: EventTarget | null, container: Element): ScrollerSnapshot[] | null {
  const path = ancestorsBelow(target, container).map((element) => ({ element, style: window.getComputedStyle(element) }));
  if (path.some(({ element, style }) => TOUCH_KEEPERS.some((keeps) => keeps(element, style)))) return null;
  return path
    .filter(({ element, style }) => isHorizontalScroller(element, style))
    .map(({ element }) => snapshotScroller(element));
}

/**
 * Whether a finished swipe in `direction` belongs to one of the scrollers under the
 * finger: one that could scroll that way when the finger landed, or one that moved.
 */
export function scrollersKeepSwipe(scrollers: readonly ScrollerSnapshot[], direction: SwipeDirection): boolean {
  return scrollers.some((scroller) => scroller.canScroll[direction]
    || Math.abs(scroller.element.scrollLeft - scroller.scrollLeft) > 1);
}

function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
}

type SwipeStart = { x: number; y: number; time: number; scrollers: readonly ScrollerSnapshot[] };

type UseWorkspaceSwipeNavigationOptions = {
  enabled: boolean;
  /** The workspace content element; null until it is mounted. */
  container: HTMLElement | null;
  tabIds: readonly AppTab[];
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  onOpenMenu: () => void;
};

/** Attaches the swipe gesture to `container` while `enabled` (mobile layout). */
export function useWorkspaceSwipeNavigation({
  enabled,
  container,
  tabIds,
  activeTab,
  onSelectTab,
  onOpenMenu,
}: UseWorkspaceSwipeNavigationOptions) {
  // Read through a ref so the listeners are attached once per container, not per render.
  const latest = useRef({ tabIds, activeTab, onSelectTab, onOpenMenu });
  useEffect(() => {
    latest.current = { tabIds, activeTab, onSelectTab, onOpenMenu };
  }, [tabIds, activeTab, onSelectTab, onOpenMenu]);

  useEffect(() => {

    if (!enabled || !container) return undefined;

    let start: SwipeStart | null = null;

    const handleTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        start = null;
        return;
      }
      const touch = event.touches[0];
      const viewportWidth = window.innerWidth;
      if (touch.clientX < SWIPE_EDGE_GUARD_PX || touch.clientX > viewportWidth - SWIPE_EDGE_GUARD_PX) {
        start = null;
        return;
      }
      const scrollers = inspectTouchTarget(event.target, container);
      start = scrollers && { x: touch.clientX, y: touch.clientY, time: Date.now(), scrollers };
    };

    const handleTouchMove = (event: TouchEvent) => {
      if (start && event.touches.length > 1) start = null;
    };

    const handleTouchEnd = (event: TouchEvent) => {
      const origin = start;
      start = null;
      if (!origin) return;
      const touch = event.changedTouches[0];
      if (!touch) return;

      const direction = classifySwipe(
        touch.clientX - origin.x,
        touch.clientY - origin.y,
        Date.now() - origin.time,
        container.clientWidth || window.innerWidth,
      );
      if (!direction || hasTextSelection() || scrollersKeepSwipe(origin.scrollers, direction)) return;

      const { tabIds: currentTabs, activeTab: currentTab } = latest.current;
      const action = resolveSwipeAction(currentTabs, currentTab, direction);
      if (!action) return;
      if (action.type === 'menu') latest.current.onOpenMenu();
      else latest.current.onSelectTab(action.tab);
    };

    const handleTouchCancel = () => {
      start = null;
    };

    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchmove', handleTouchMove, { passive: true });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('touchcancel', handleTouchCancel, { passive: true });
    return () => {
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchCancel);
    };
  }, [container, enabled]);
}
