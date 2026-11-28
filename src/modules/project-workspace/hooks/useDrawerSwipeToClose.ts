import { useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

import {
  DRAWER_DRAG_IDLE,
  drawerOffset,
  drawerProgress,
  moveDrawerDrag,
  releaseDrawerDrag,
  startDrawerDrag,
} from '@/modules/project-workspace/utils/drawerDrag';
import type { DragSample, DrawerDragState, DrawerRelease } from '@/modules/project-workspace/utils/drawerDrag';
import { inspectTouchTarget } from '@/modules/project-workspace/utils/touchTarget';

type DrawerParts = {
  /** The full-screen overlay holding both; it receives every touch while open. */
  overlay: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLElement | null>;
  backdrop: RefObject<HTMLElement | null>;
};

type UseDrawerSwipeToCloseOptions = DrawerParts & {
  open: boolean;
  onClose: () => void;
};

const sampleOf = (touch: Touch): DragSample => ({ x: touch.clientX, y: touch.clientY, t: performance.now() });

/** Inline styles this hook writes; the stylesheet owns every resting pose. */
const clearPose = (element: HTMLElement | null) => {
  if (!element) return;
  element.style.transform = '';
  element.style.opacity = '';
  element.style.transition = '';
};

/**
 * What letting go does to the drawer. Both endings hand the motion back to the
 * stylesheet's transitions, from wherever the finger left the drawer.
 */
const RELEASE_EFFECTS: Record<DrawerRelease, (parts: { panel: HTMLElement | null; backdrop: HTMLElement | null }, close: () => void, event: TouchEvent, onBackdrop: boolean) => void> = {
  // The closed pose is written inline at once, so the slide starts this frame instead of
  // waiting for React; the open-state effect clears it once the closed render is in.
  close: ({ panel, backdrop }, close, event) => {
    if (event.cancelable) event.preventDefault();
    if (panel) {
      panel.style.transition = '';
      panel.style.transform = 'translateX(-100%)';
    }
    if (backdrop) {
      backdrop.style.transition = '';
      backdrop.style.opacity = '0';
    }
    close();
  },
  restore: ({ panel, backdrop }) => {
    clearPose(panel);
    clearPose(backdrop);
  },
  // A tap on the dim closes; preventing the touch's default keeps the click iOS would
  // send afterwards from landing on whatever is under the overlay once it lets taps through.
  tap: (_parts, close, event, onBackdrop) => {
    if (!onBackdrop) return;
    if (event.cancelable) event.preventDefault();
    close();
  },
  none: () => {},
};

/**
 * [local] Swipe the open mobile drawer, or its dim, to the left to close it
 * (utils/drawerDrag.ts, docs/fork/GESTURES.md). The panel follows the finger by
 * writing its transform directly, so a drag never re-renders the sidebar. Letting go
 * past 30% of its width, or with a flick, closes it; otherwise it springs back. A tap
 * on the dim closes it as before.
 */
export function useDrawerSwipeToClose({ overlay, panel, backdrop, open, onClose }: UseDrawerSwipeToCloseOptions) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Whatever pose a drag left inline belongs to the drag; once the drawer has rendered
  // open or closed, the stylesheet owns it again (an unchanged value, so nothing moves).
  useLayoutEffect(() => {
    clearPose(panel.current);
    clearPose(backdrop.current);
  }, [open, panel, backdrop]);

  useEffect(() => {
    const surface = overlay.current;
    if (!surface || !open) return undefined;
    let state: DrawerDragState = DRAWER_DRAG_IDLE;
    let startedOnBackdrop = false;

    const follow = () => {
      const offset = drawerOffset(state);
      const panelElement = panel.current;
      const backdropElement = backdrop.current;
      if (panelElement) {
        panelElement.style.transition = 'none';
        panelElement.style.transform = `translateX(${offset}px)`;
      }
      if (backdropElement) {
        backdropElement.style.transition = 'none';
        backdropElement.style.opacity = String(1 - drawerProgress(state));
      }
    };

    const onStart = (event: TouchEvent) => {
      startedOnBackdrop = event.target === backdrop.current;
      const width = panel.current?.getBoundingClientRect().width ?? 0;
      state = startDrawerDrag(sampleOf(event.touches[0]), event.touches.length, width, inspectTouchTarget(event.target, surface));
    };
    const onMove = (event: TouchEvent) => {
      state = event.touches.length === 1 ? moveDrawerDrag(state, sampleOf(event.touches[0])) : { phase: 'ignored', origin: null };
      if (state.phase !== 'dragging') return;
      if (event.cancelable) event.preventDefault();
      follow();
    };
    const onEnd = (event: TouchEvent) => {
      const outcome = releaseDrawerDrag(state, sampleOf(event.changedTouches[0]));
      state = DRAWER_DRAG_IDLE;
      RELEASE_EFFECTS[outcome]({ panel: panel.current, backdrop: backdrop.current }, () => onCloseRef.current(), event, startedOnBackdrop);
    };
    // The system took the touch (a call, the app switcher): the drawer stays open.
    const onCancel = () => {
      state = DRAWER_DRAG_IDLE;
      clearPose(panel.current);
      clearPose(backdrop.current);
    };

    surface.addEventListener('touchstart', onStart, { passive: true });
    surface.addEventListener('touchmove', onMove, { passive: false });
    surface.addEventListener('touchend', onEnd, { passive: false });
    surface.addEventListener('touchcancel', onCancel);
    return () => {
      surface.removeEventListener('touchstart', onStart);
      surface.removeEventListener('touchmove', onMove);
      surface.removeEventListener('touchend', onEnd);
      surface.removeEventListener('touchcancel', onCancel);
    };
  }, [open, overlay, panel, backdrop]);
}
