import { useEffect, useRef } from 'react';

import type { AppTab } from '@/shared/types';
import type { DrawerSlot } from '@/modules/project-workspace/context/MobileDrawerContext';
import {
  DRAWER_DRAG_IDLE,
  drawerOffset,
  drawerOpenness,
  moveDrawerDrag,
  releaseDrawerDrag,
  startDrawerDrag,
} from '@/modules/project-workspace/utils/drawerDrag';
import type { DrawerDragState } from '@/modules/project-workspace/utils/drawerDrag';
import {
  hasTextSelection,
  holdVerticalScrollers,
  inspectTouchTarget,
  scrollersKeepSwipe,
} from '@/modules/project-workspace/utils/touchTarget';
import type { ScrollerSnapshot, SwipeDirection } from '@/modules/project-workspace/utils/touchTarget';
import { getIsPWA } from '@/shared/hooks/useDeviceSettings';
import { listenToSingleTouch } from '@/shared/touchGesture';
import type { TouchSample } from '@/shared/touchGesture';

/**
 * [local] Mobile swipe navigation between workspace tabs (docs/fork/GESTURES.md).
 *
 * A horizontal swipe anywhere in the workspace content switches tabs: finger moving
 * left goes to the next tab (to the right in the tab strip), finger moving right goes
 * to the previous one. On the first tab (or the home screen) a drag to the right pulls
 * the menu drawer out instead, following the finger like an iOS sidebar
 * (utils/drawerDrag.ts), and letting go opens it or puts it back.
 *
 * It deliberately stays out of the way of everything else:
 * - in a browser tab, touches that start next to the left/right screen edge belong to
 *   the system (Safari's back gesture), so they are ignored; the home-screen app has no
 *   such gesture, so there the edge is where a drawer drag naturally starts;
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

type SwipeStart = {
  origin: TouchSample;
  target: EventTarget | null;
  scrollers: readonly ScrollerSnapshot[];
  /** The drawer drag, where a drag to the right means the menu; idle otherwise. */
  drawer: DrawerDragState;
  /** Lets the transcript scroll again once a drawer drag ends; set while one is under way. */
  releaseScroll: (() => void) | null;
};

type UseWorkspaceSwipeNavigationOptions = {
  enabled: boolean;
  /** The workspace content element; null until it is mounted. */
  container: HTMLElement | null;
  tabIds: readonly AppTab[];
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  /** The mobile drawer, which a drag to the right from the first tab pulls out. */
  drawer: DrawerSlot;
};

/** Attaches the swipe gesture to `container` while `enabled` (mobile layout). */
export function useWorkspaceSwipeNavigation({
  enabled,
  container,
  tabIds,
  activeTab,
  onSelectTab,
  drawer,
}: UseWorkspaceSwipeNavigationOptions) {
  // Read through a ref so the listeners are attached once per container, not per render.
  const latest = useRef({ tabIds, activeTab, onSelectTab });
  useEffect(() => {
    latest.current = { tabIds, activeTab, onSelectTab };
  }, [tabIds, activeTab, onSelectTab]);

  useEffect(() => {
    if (!enabled || !container) return undefined;

    let swipe: SwipeStart | null = null;
    const edgeGuard = getIsPWA() ? 0 : SWIPE_EDGE_GUARD_PX;
    const nearScreenEdge = (x: number) => x < edgeGuard || x > window.innerWidth - edgeGuard;
    const backOpensMenu = () => {
      const { tabIds: currentTabs, activeTab: currentTab } = latest.current;
      return resolveSwipeAction(currentTabs, currentTab, 'previous')?.type === 'menu';
    };
    const endDrawerDrag = (current: SwipeStart, open: boolean) => {
      current.releaseScroll?.();
      drawer.get()?.settle(open);
    };

    // A tab switch is decided at touchend, from the whole movement. The drawer drag is
    // decided once the finger leaves the tap slop, and then follows it.
    return listenToSingleTouch(container, {
      start: (origin, event) => {
        const scrollers = nearScreenEdge(origin.x) ? null : inspectTouchTarget(event.target, container);
        const handle = drawer.get();
        swipe = scrollers && {
          origin,
          target: event.target,
          scrollers,
          drawer: handle && backOpensMenu() ? startDrawerDrag('open', origin, handle.width(), scrollers) : DRAWER_DRAG_IDLE,
          releaseScroll: null,
        };
      },
      move: (point) => {
        const current = swipe;
        if (!current || current.drawer.phase === 'idle' || current.drawer.phase === 'ignored') return;
        const wasDragging = current.drawer.phase === 'dragging';
        current.drawer = moveDrawerDrag(current.drawer, point);
        if (current.drawer.phase !== 'dragging') return;
        if (!wasDragging) {
          // A drag that starts as a text selection stays one.
          if (hasTextSelection()) {
            current.drawer = { phase: 'ignored', origin: current.origin };
            return;
          }
          current.releaseScroll = holdVerticalScrollers(current.target, container);
        }
        drawer.get()?.follow(drawerOffset(current.drawer), drawerOpenness(current.drawer));
      },
      end: (point) => {
        const current = swipe;
        swipe = null;
        if (!current) return;
        if (current.drawer.phase === 'dragging') {
          endDrawerDrag(current, releaseDrawerDrag(current.drawer, point) === 'commit');
          return;
        }
        const direction = classifySwipe(
          point.x - current.origin.x,
          point.y - current.origin.y,
          point.t - current.origin.t,
          container.clientWidth || window.innerWidth,
        );
        if (!direction || hasTextSelection() || scrollersKeepSwipe(current.scrollers, direction)) return;

        const { tabIds: currentTabs, activeTab: currentTab } = latest.current;
        const action = resolveSwipeAction(currentTabs, currentTab, direction);
        // The menu opens only through the drawer drag above.
        if (action?.type === 'tab') latest.current.onSelectTab(action.tab);
      },
      cancel: () => {
        const current = swipe;
        swipe = null;
        if (current?.drawer.phase === 'dragging') endDrawerDrag(current, false);
      },
    }, { claimsTouch: false });
  }, [container, drawer, enabled]);
}
