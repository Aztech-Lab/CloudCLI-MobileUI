/**
 * [local] Swipe to close the mobile drawer (docs/fork/GESTURES.md). Pure gesture states,
 * driven by hooks/useDrawerSwipeToClose.ts.
 *
 * The axis is decided on the first move, by the same rule the sidebar's pull to refresh
 * uses (utils/pullToRefresh.ts): left and mostly horizontal is a drag of the drawer;
 * anything else is left alone for the whole touch, so the list's scroll and its pull
 * never fight a drag. The two claims are disjoint: a pull needs `dy >= |dx|`, a drag
 * `-dx > |dy|`.
 */

import { scrollersKeepSwipe } from '@/modules/project-workspace/utils/touchTarget';
import type { ScrollerSnapshot } from '@/modules/project-workspace/utils/touchTarget';

/** Dragged further than this share of the drawer's width, letting go closes it. */
export const DRAWER_CLOSE_RATIO = 0.3;
/** A leftward flick at least this fast (px/ms) closes it from any distance. */
export const DRAWER_FLICK_VELOCITY = 0.5;
/** The release velocity is measured over the last this many ms of the drag. */
export const DRAWER_VELOCITY_WINDOW_MS = 80;
/** A touch that ends within this distance of where it landed is a tap. */
export const DRAWER_TAP_SLOP_PX = 10;

export type DragSample = { x: number; y: number; t: number };

export type DrawerDragState =
  | { phase: 'idle' }
  /** One finger down; the axis is not decided yet. */
  | { phase: 'pending'; origin: DragSample; width: number; scrollers: readonly ScrollerSnapshot[] }
  /** The drawer follows the finger; `samples` holds the recent ones, for the release velocity. */
  | { phase: 'dragging'; origin: DragSample; width: number; samples: readonly DragSample[] }
  /** Not a drag: scrolling, a pull, a second finger. `origin` is kept to recognise a tap. */
  | { phase: 'ignored'; origin: DragSample | null };

export const DRAWER_DRAG_IDLE: DrawerDragState = { phase: 'idle' };

/** What letting go does. */
export type DrawerRelease = 'close' | 'restore' | 'tap' | 'none';

/**
 * A finger lands on the open drawer or its dim. `scrollers` is what inspectTouchTarget
 * found under it, or null when an ancestor keeps the touch (a field, a code block).
 */
export function startDrawerDrag(
  point: DragSample,
  touchCount: number,
  width: number,
  scrollers: readonly ScrollerSnapshot[] | null,
): DrawerDragState {
  if (touchCount !== 1) return { phase: 'ignored', origin: null };
  if (!scrollers) return { phase: 'ignored', origin: point };
  return { phase: 'pending', origin: point, width, scrollers };
}

const keepRecent = (samples: readonly DragSample[], now: number) => {
  const recent = samples.filter((sample) => now - sample.t <= DRAWER_VELOCITY_WINDOW_MS);
  // Two samples at least, so a pause before letting go still reads as no velocity, not none.
  return recent.length >= 2 ? recent : samples.slice(-2);
};

const MOVE: { [P in DrawerDragState['phase']]: (state: Extract<DrawerDragState, { phase: P }>, point: DragSample) => DrawerDragState } = {
  idle: (state) => state,
  ignored: (state) => state,
  pending: (state, point) => {
    const dx = point.x - state.origin.x;
    const dy = point.y - state.origin.y;
    if (dx === 0 && dy === 0) return state;
    const leftwards = dx < 0 && -dx > Math.abs(dy);
    return leftwards && !scrollersKeepSwipe(state.scrollers, 'next')
      ? { phase: 'dragging', origin: state.origin, width: state.width, samples: [state.origin, point] }
      : { phase: 'ignored', origin: state.origin };
  },
  dragging: (state, point) => ({ ...state, samples: keepRecent([...state.samples, point], point.t) }),
};

/** The finger moves: the first move decides the axis, later ones move the drawer. */
export function moveDrawerDrag(state: DrawerDragState, point: DragSample): DrawerDragState {
  return (MOVE[state.phase] as (state: DrawerDragState, point: DragSample) => DrawerDragState)(state, point);
}

/** Where the drawer sits, in px from open: 0 when open, `-width` when fully closed. */
export function drawerOffset(state: DrawerDragState): number {
  if (state.phase !== 'dragging') return 0;
  const dx = state.samples[state.samples.length - 1].x - state.origin.x;
  return Math.min(0, Math.max(-state.width, dx));
}

/** How far towards closed the drawer is, 0 to 1: the dim fades by it. */
export function drawerProgress(state: DrawerDragState): number {
  return state.phase === 'dragging' && state.width > 0 ? -drawerOffset(state) / state.width : 0;
}

/** Horizontal velocity, px/ms, over the samples' span; negative is leftwards. */
export function releaseVelocity(samples: readonly DragSample[]): number {
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dt = last.t - first.t;
  return dt > 0 ? (last.x - first.x) / dt : 0;
}

const isTap = (origin: DragSample | null, point: DragSample) => origin !== null
  && Math.hypot(point.x - origin.x, point.y - origin.y) <= DRAWER_TAP_SLOP_PX;

const RELEASE: { [P in DrawerDragState['phase']]: (state: Extract<DrawerDragState, { phase: P }>, point: DragSample) => DrawerRelease } = {
  idle: () => 'none',
  pending: (state, point) => (isTap(state.origin, point) ? 'tap' : 'none'),
  ignored: (state, point) => (isTap(state.origin, point) ? 'tap' : 'none'),
  dragging: (state, point) => {
    const moved = moveDrawerDrag(state, point) as Extract<DrawerDragState, { phase: 'dragging' }>;
    const velocity = releaseVelocity(moved.samples);
    const pastThreshold = -drawerOffset(moved) >= state.width * DRAWER_CLOSE_RATIO;
    const flickedLeft = velocity <= -DRAWER_FLICK_VELOCITY;
    const flickedBack = velocity >= DRAWER_FLICK_VELOCITY;
    return flickedLeft || (pastThreshold && !flickedBack) ? 'close' : 'restore';
  },
};

/** The finger lifts at `point`. */
export function releaseDrawerDrag(state: DrawerDragState, point: DragSample): DrawerRelease {
  return (RELEASE[state.phase] as (state: DrawerDragState, point: DragSample) => DrawerRelease)(state, point);
}
