/**
 * [local] Swipe to close the mobile drawer (docs/fork/GESTURES.md). Pure gesture states,
 * driven by hooks/useDrawerSwipeToClose.ts.
 *
 * The axis is decided on the first move, by the rule the sidebar's pull to refresh uses
 * too (`dominantDirection`, shared/touchGesture.ts): 'left' is a drag of the drawer;
 * anything else is left alone for the whole touch, so the list's scroll and its pull
 * ('down') never fight a drag.
 */

import { scrollersKeepSwipe } from '@/modules/project-workspace/utils/touchTarget';
import type { ScrollerSnapshot } from '@/modules/project-workspace/utils/touchTarget';
import { dominantDirection } from '@/shared/touchGesture';
import type { TouchSample } from '@/shared/touchGesture';

/** Dragged further than this share of the drawer's width, letting go closes it. */
export const DRAWER_CLOSE_RATIO = 0.3;
/** A leftward flick at least this fast (px/ms) closes it from any distance. */
export const DRAWER_FLICK_VELOCITY = 0.5;
/** The release velocity is measured over the last this many ms of the drag. */
export const DRAWER_VELOCITY_WINDOW_MS = 80;
/** A touch that ends within this distance of where it landed is a tap. */
export const DRAWER_TAP_SLOP_PX = 10;

export type DrawerDragState =
  | { phase: 'idle' }
  /** One finger down; the axis is not decided yet. */
  | { phase: 'pending'; origin: TouchSample; width: number; scrollers: readonly ScrollerSnapshot[] }
  /** The drawer follows the finger; `samples` holds the recent ones, for the release velocity. */
  | { phase: 'dragging'; origin: TouchSample; width: number; samples: readonly TouchSample[] }
  /** Not a drag: scrolling, a pull, a field under the finger. `origin` is kept to recognise a tap. */
  | { phase: 'ignored'; origin: TouchSample };

export const DRAWER_DRAG_IDLE: DrawerDragState = { phase: 'idle' };

/** What letting go does. */
export type DrawerRelease = 'close' | 'restore' | 'tap' | 'none';

/**
 * A finger lands on the open drawer or its dim. `scrollers` is what inspectTouchTarget
 * found under it, or null when an ancestor keeps the touch (a field, a code block).
 */
export function startDrawerDrag(
  point: TouchSample,
  width: number,
  scrollers: readonly ScrollerSnapshot[] | null,
): DrawerDragState {
  if (!scrollers) return { phase: 'ignored', origin: point };
  return { phase: 'pending', origin: point, width, scrollers };
}

const keepRecent = (samples: readonly TouchSample[], now: number) => {
  const recent = samples.filter((sample) => now - sample.t <= DRAWER_VELOCITY_WINDOW_MS);
  // Two samples at least, so a pause before letting go still reads as no velocity, not none.
  return recent.length >= 2 ? recent : samples.slice(-2);
};

const MOVE: { [P in DrawerDragState['phase']]: (state: Extract<DrawerDragState, { phase: P }>, point: TouchSample) => DrawerDragState } = {
  idle: (state) => state,
  ignored: (state) => state,
  pending: (state, point) => {
    const direction = dominantDirection(state.origin, point);
    if (!direction) return state;
    return direction === 'left' && !scrollersKeepSwipe(state.scrollers, 'next')
      ? { phase: 'dragging', origin: state.origin, width: state.width, samples: [state.origin, point] }
      : { phase: 'ignored', origin: state.origin };
  },
  dragging: (state, point) => ({ ...state, samples: keepRecent([...state.samples, point], point.t) }),
};

/** The finger moves: the first move decides the axis, later ones move the drawer. */
export function moveDrawerDrag(state: DrawerDragState, point: TouchSample): DrawerDragState {
  return (MOVE[state.phase] as (state: DrawerDragState, point: TouchSample) => DrawerDragState)(state, point);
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
export function releaseVelocity(samples: readonly TouchSample[]): number {
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dt = last.t - first.t;
  return dt > 0 ? (last.x - first.x) / dt : 0;
}

const isTap = (origin: TouchSample, point: TouchSample) => Math.hypot(point.x - origin.x, point.y - origin.y) <= DRAWER_TAP_SLOP_PX;

const RELEASE: { [P in DrawerDragState['phase']]: (state: Extract<DrawerDragState, { phase: P }>, point: TouchSample) => DrawerRelease } = {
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
export function releaseDrawerDrag(state: DrawerDragState, point: TouchSample): DrawerRelease {
  return (RELEASE[state.phase] as (state: DrawerDragState, point: TouchSample) => DrawerRelease)(state, point);
}
