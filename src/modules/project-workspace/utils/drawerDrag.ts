/**
 * [local] The mobile drawer follows the finger both ways (docs/fork/GESTURES.md): a drag
 * on the open drawer closes it (hooks/useDrawerSwipeToClose.ts), and a drag to the right
 * on the first workspace tab pulls it out (hooks/useWorkspaceSwipeNavigation.ts). Pure
 * gesture states; the two drags differ only in their spec (DRAG_KINDS).
 *
 * Each drag decides once whether the touch is its own, and keeps that for the whole touch:
 * - closing: on the first move, by the rule the sidebar's pull to refresh uses too
 *   (`dominantDirection`, shared/touchGesture.ts): 'left' is a drag of the drawer; anything
 *   else is left alone, so the list's scroll and its pull ('down') never fight a drag.
 * - opening: once the finger has left the tap slop, and only for a clearly sideways move,
 *   because it listens on the transcript, whose vertical scroll must never be taken.
 */

import { scrollersKeepSwipe } from '@/modules/project-workspace/utils/touchTarget';
import type { ScrollerSnapshot } from '@/modules/project-workspace/utils/touchTarget';
import { dominantDirection, TAP_SLOP_PX } from '@/shared/touchGesture';
import type { TouchPoint, TouchSample } from '@/shared/touchGesture';

/** Dragged further than this share of the drawer's width, letting go completes the drag. */
export const DRAWER_COMMIT_RATIO = 0.3;
/** A flick at least this fast (px/ms) completes the drag from any distance, or undoes it the other way. */
export const DRAWER_FLICK_VELOCITY = 0.5;
/** The release velocity is measured over the last this many ms of the drag. */
export const DRAWER_VELOCITY_WINDOW_MS = 80;
/** A touch that ends within this distance of where it landed is a tap. */
export const DRAWER_TAP_SLOP_PX = TAP_SLOP_PX;
/** Opening: the move must be at least this many times wider than it is tall. */
export const DRAWER_OPEN_AXIS_RATIO = 1.5;

/** What the drag does: close the open drawer, or open the closed one. */
export type DrawerDragKind = 'close' | 'open';

export type DrawerDragState =
  | { phase: 'idle' }
  /** One finger down; whether it is a drag is not decided yet. */
  | { phase: 'pending'; kind: DrawerDragKind; origin: TouchSample; width: number; scrollers: readonly ScrollerSnapshot[] }
  /** The drawer follows the finger; `samples` holds the recent ones, for the release velocity. */
  | { phase: 'dragging'; kind: DrawerDragKind; origin: TouchSample; width: number; samples: readonly TouchSample[] }
  /** Not a drag: scrolling, a pull, a field under the finger. `origin` is kept to recognise a tap. */
  | { phase: 'ignored'; origin: TouchSample };

export const DRAWER_DRAG_IDLE: DrawerDragState = { phase: 'idle' };

/** What letting go does: complete the drag, put the drawer back, a tap, or nothing. */
export type DrawerRelease = 'commit' | 'restore' | 'tap' | 'none';

type DragKindSpec = {
  /** +1 when the finger moves right to complete the drag, -1 when it moves left. */
  sign: 1 | -1;
  /** Whether the move from `origin` to `point` makes the touch a drag (true), not one (false), or cannot tell yet (null). */
  decide: (origin: TouchPoint, point: TouchPoint, scrollers: readonly ScrollerSnapshot[]) => boolean | null;
};

const DRAG_KINDS: Record<DrawerDragKind, DragKindSpec> = {
  close: {
    sign: -1,
    decide: (origin, point, scrollers) => {
      const direction = dominantDirection(origin, point);
      return direction && direction === 'left' && !scrollersKeepSwipe(scrollers, 'next');
    },
  },
  open: {
    sign: 1,
    decide: (origin, point, scrollers) => {
      const dx = point.x - origin.x;
      const dy = point.y - origin.y;
      if (Math.hypot(dx, dy) <= TAP_SLOP_PX) return null;
      return dx > 0 && dx >= Math.abs(dy) * DRAWER_OPEN_AXIS_RATIO && !scrollersKeepSwipe(scrollers, 'previous');
    },
  },
};

/**
 * A finger lands. `scrollers` is what inspectTouchTarget found under it, or null when an
 * ancestor keeps the touch (a field, a code block); `width` is the drawer panel's.
 */
export function startDrawerDrag(
  kind: DrawerDragKind,
  point: TouchSample,
  width: number,
  scrollers: readonly ScrollerSnapshot[] | null,
): DrawerDragState {
  if (!scrollers) return { phase: 'ignored', origin: point };
  return { phase: 'pending', kind, origin: point, width, scrollers };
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
    const isDrag = DRAG_KINDS[state.kind].decide(state.origin, point, state.scrollers);
    if (isDrag === null) return state;
    return isDrag
      ? { phase: 'dragging', kind: state.kind, origin: state.origin, width: state.width, samples: [state.origin, point] }
      : { phase: 'ignored', origin: state.origin };
  },
  dragging: (state, point) => ({ ...state, samples: keepRecent([...state.samples, point], point.t) }),
};

/** The finger moves: it may decide the drag, and once dragging, moves the drawer. */
export function moveDrawerDrag(state: DrawerDragState, point: TouchSample): DrawerDragState {
  return (MOVE[state.phase] as (state: DrawerDragState, point: TouchSample) => DrawerDragState)(state, point);
}

export type DrawerDragging = Extract<DrawerDragState, { phase: 'dragging' }>;

/** How far the finger has carried the drawer towards the drag's end, 0 to its width. */
const travel = (state: DrawerDragging) => {
  const dx = state.samples[state.samples.length - 1].x - state.origin.x;
  return Math.min(state.width, Math.max(0, DRAG_KINDS[state.kind].sign * dx));
};

/** Where the dragged drawer sits, in px from open: 0 when open, `-width` when fully closed. */
export function drawerOffset(state: DrawerDragging): number {
  // 0 - travel: a drawer at rest is +0 px from open, not -0.
  return state.kind === 'close' ? 0 - travel(state) : travel(state) - state.width;
}

/** How open the dragged drawer is, 1 to 0: the dim fades with it. */
export function drawerOpenness(state: DrawerDragging): number {
  return state.width > 0 ? 1 + drawerOffset(state) / state.width : 1;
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
    const moved = moveDrawerDrag(state, point) as DrawerDragging;
    // Positive is towards the drag's end, whichever way that is.
    const velocity = DRAG_KINDS[state.kind].sign * releaseVelocity(moved.samples);
    const pastThreshold = travel(moved) >= state.width * DRAWER_COMMIT_RATIO;
    const flickedOn = velocity >= DRAWER_FLICK_VELOCITY;
    const flickedBack = velocity <= -DRAWER_FLICK_VELOCITY;
    return flickedOn || (pastThreshold && !flickedBack) ? 'commit' : 'restore';
  },
};

/** The finger lifts at `point`. */
export function releaseDrawerDrag(state: DrawerDragState, point: TouchSample): DrawerRelease {
  return (RELEASE[state.phase] as (state: DrawerDragState, point: TouchSample) => DrawerRelease)(state, point);
}
