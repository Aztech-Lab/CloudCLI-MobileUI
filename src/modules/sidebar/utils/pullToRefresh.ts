/**
 * [local] Pull to refresh in the sidebar's list (docs/fork/PWA.md): the home-screen app
 * has no reload button. Pure gesture logic, driven by hooks/usePullToRefresh.ts.
 *
 * A pull only starts with the list at its very top, and the axis is decided on the
 * first move (`dominantDirection`, shared/touchGesture.ts): 'down' is a pull; anything
 * else (a sideways swipe, an upward scroll) is left alone for the whole touch, so the
 * swipe-tab and drawer gestures and normal scrolling never fight it.
 */

import { dominantDirection } from '@/shared/touchGesture';
import type { TouchPoint } from '@/shared/touchGesture';

/** Finger travel, in px, past which letting go refreshes. */
export const PULL_TRIGGER_PX = 70;
/** The indicator follows the finger at this fraction of its travel, up to the cap. */
export const PULL_RESISTANCE = 0.6;
export const PULL_MAX_OFFSET_PX = 72;

export type PullState =
  | { phase: 'idle' }
  /** Finger down with the list at its top; the axis is not decided yet. */
  | { phase: 'pending'; origin: TouchPoint }
  /** A downward pull; `travel` is the finger's distance below where it landed. */
  | { phase: 'pulling'; origin: TouchPoint; travel: number }
  /** Not a pull: the touch belongs to scrolling or another gesture until it ends. */
  | { phase: 'ignored' };

export const PULL_IDLE: PullState = { phase: 'idle' };

/** A finger lands on the list. A pull starts only with the list at its very top. */
export function startPull(point: TouchPoint, scrollTop: number): PullState {
  return scrollTop <= 0 ? { phase: 'pending', origin: point } : { phase: 'ignored' };
}

const MOVE: { [P in PullState['phase']]: (state: Extract<PullState, { phase: P }>, point: TouchPoint) => PullState } = {
  idle: (state) => state,
  ignored: (state) => state,
  pending: (state, point) => {
    const direction = dominantDirection(state.origin, point);
    if (!direction) return state;
    return direction === 'down'
      ? { phase: 'pulling', origin: state.origin, travel: point.y - state.origin.y }
      : { phase: 'ignored' };
  },
  pulling: (state, point) => ({ ...state, travel: Math.max(0, point.y - state.origin.y) }),
};

/** The finger moves: the first move decides the axis, later ones track the pull. */
export function movePull(state: PullState, point: TouchPoint): PullState {
  return (MOVE[state.phase] as (state: PullState, point: TouchPoint) => PullState)(state, point);
}

const travelOf = (state: PullState) => (state.phase === 'pulling' ? state.travel : 0);

/** How far the indicator has come down, in px. */
export const pullOffset = (state: PullState) => Math.min(PULL_MAX_OFFSET_PX, travelOf(state) * PULL_RESISTANCE);

/** Letting go now refreshes. */
export const isPullArmed = (state: PullState) => travelOf(state) >= PULL_TRIGGER_PX;

/** The pull owns the touch: the list must not scroll or bounce under it. */
export const isPulling = (state: PullState): state is Extract<PullState, { phase: 'pulling' }> => state.phase === 'pulling';
