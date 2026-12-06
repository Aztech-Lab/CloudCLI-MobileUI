import { useEffect } from 'react';
import type { RefObject } from 'react';

import type { DrawerHandle } from '@/modules/project-workspace/context/MobileDrawerContext';
import {
  DRAWER_DRAG_IDLE,
  drawerOffset,
  drawerOpenness,
  moveDrawerDrag,
  releaseDrawerDrag,
  startDrawerDrag,
} from '@/modules/project-workspace/utils/drawerDrag';
import type { DrawerDragState, DrawerRelease } from '@/modules/project-workspace/utils/drawerDrag';
import { inspectTouchTarget } from '@/modules/project-workspace/utils/touchTarget';
import { listenToSingleTouch } from '@/shared/touchGesture';

type UseDrawerSwipeToCloseOptions = {
  /** The full-screen overlay holding the panel and its dim; it receives every touch while open. */
  overlay: RefObject<HTMLElement | null>;
  backdrop: RefObject<HTMLElement | null>;
  drawer: DrawerHandle;
  open: boolean;
};

/** What letting go does to the open drawer. */
const RELEASE_EFFECTS: Record<DrawerRelease, (drawer: DrawerHandle, event: TouchEvent, onBackdrop: boolean) => void> = {
  commit: (drawer, event) => {
    if (event.cancelable) event.preventDefault();
    drawer.settle(false);
  },
  restore: (drawer) => drawer.settle(true),
  // A tap on the dim closes; preventing the touch's default keeps the click iOS would
  // send afterwards from landing on whatever is under the overlay once it lets taps through.
  tap: (drawer, event, onBackdrop) => {
    if (!onBackdrop) return;
    if (event.cancelable) event.preventDefault();
    drawer.settle(false);
  },
  none: () => {},
};

/**
 * [local] Swipe the open mobile drawer, or its dim, to the left to close it
 * (utils/drawerDrag.ts, docs/fork/GESTURES.md). The panel follows the finger through the
 * drawer's handle, which writes its transform directly, so a drag never re-renders the
 * sidebar. Letting go past 30% of its width, or with a flick, closes it; otherwise it
 * springs back. A tap on the dim closes it as before.
 */
export function useDrawerSwipeToClose({ overlay, backdrop, drawer, open }: UseDrawerSwipeToCloseOptions) {
  useEffect(() => {
    const surface = overlay.current;
    if (!surface || !open) return undefined;
    let state: DrawerDragState = DRAWER_DRAG_IDLE;
    let startedOnBackdrop = false;

    return listenToSingleTouch(surface, {
      start: (point, event) => {
        startedOnBackdrop = event.target === backdrop.current;
        state = startDrawerDrag('close', point, drawer.width(), inspectTouchTarget(event.target, surface));
      },
      move: (point, event) => {
        state = moveDrawerDrag(state, point);
        if (state.phase !== 'dragging') return;
        if (event.cancelable) event.preventDefault();
        drawer.follow(drawerOffset(state), drawerOpenness(state));
      },
      end: (point, event) => {
        const outcome = releaseDrawerDrag(state, point);
        state = DRAWER_DRAG_IDLE;
        RELEASE_EFFECTS[outcome](drawer, event, startedOnBackdrop);
      },
      // A second finger, or the system took the touch (a call, the app switcher): the
      // drawer stays open, back in its resting pose.
      cancel: () => {
        state = DRAWER_DRAG_IDLE;
        drawer.settle(true);
      },
    }, { claimsTouch: true });
  }, [open, overlay, backdrop, drawer]);
}
