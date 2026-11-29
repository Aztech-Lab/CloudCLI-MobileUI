import { useEffect, useRef } from 'react';

import type { AppTab } from '@/shared/types';
import {
  hasTextSelection,
  inspectTouchTarget,
  scrollersKeepSwipe,
} from '@/modules/project-workspace/utils/touchTarget';
import type { ScrollerSnapshot, SwipeDirection } from '@/modules/project-workspace/utils/touchTarget';
import { listenToSingleTouch } from '@/shared/touchGesture';
import type { TouchSample } from '@/shared/touchGesture';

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

type SwipeStart = { origin: TouchSample; scrollers: readonly ScrollerSnapshot[] };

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
    const nearScreenEdge = (x: number) => x < SWIPE_EDGE_GUARD_PX || x > window.innerWidth - SWIPE_EDGE_GUARD_PX;

    // Decided at touchend from the whole movement, so it needs no moves.
    return listenToSingleTouch(container, {
      start: (origin, event) => {
        const scrollers = nearScreenEdge(origin.x) ? null : inspectTouchTarget(event.target, container);
        start = scrollers && { origin, scrollers };
      },
      end: (point) => {
        const swipe = start;
        start = null;
        if (!swipe) return;
        const direction = classifySwipe(
          point.x - swipe.origin.x,
          point.y - swipe.origin.y,
          point.t - swipe.origin.t,
          container.clientWidth || window.innerWidth,
        );
        if (!direction || hasTextSelection() || scrollersKeepSwipe(swipe.scrollers, direction)) return;

        const { tabIds: currentTabs, activeTab: currentTab } = latest.current;
        const action = resolveSwipeAction(currentTabs, currentTab, direction);
        if (!action) return;
        if (action.type === 'menu') latest.current.onOpenMenu();
        else latest.current.onSelectTab(action.tab);
      },
      cancel: () => {
        start = null;
      },
    }, { claimsTouch: false });
  }, [container, enabled]);
}
