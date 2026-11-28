import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import {
  isPullArmed,
  isPulling,
  movePull,
  PULL_IDLE,
  startPull,
} from '@/modules/sidebar/utils/pullToRefresh';
import type { PullPoint, PullState } from '@/modules/sidebar/utils/pullToRefresh';

const pointOf = (event: TouchEvent): PullPoint => ({ x: event.touches[0].clientX, y: event.touches[0].clientY });

/**
 * [local] Touch-only pull to refresh on `scrollerRef` (utils/pullToRefresh.ts). Native
 * listeners, because the move handler must be non-passive to keep the list from
 * bouncing while it pulls. Returns the live gesture state for the indicator.
 */
export function usePullToRefresh(scrollerRef: RefObject<HTMLElement | null>, onRefresh: () => void): PullState {
  const [pull, setPull] = useState<PullState>(PULL_IDLE);
  // Read at release, so a new handler identity never re-binds the listeners mid-gesture.
  const onRefreshRef = useRef(onRefresh);
  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return undefined;
    let state: PullState = PULL_IDLE;
    const update = (next: PullState) => {
      state = next;
      setPull(next);
    };

    const onStart = (event: TouchEvent) => update(startPull(pointOf(event), scroller.scrollTop, event.touches.length));
    const onMove = (event: TouchEvent) => {
      update(event.touches.length === 1 ? movePull(state, pointOf(event)) : { phase: 'ignored' });
      if (isPulling(state) && event.cancelable) event.preventDefault();
    };
    const onEnd = () => {
      if (isPullArmed(state)) onRefreshRef.current();
      update(PULL_IDLE);
    };
    // The system took the touch over (a call, the app switcher): no refresh.
    const onCancel = () => update(PULL_IDLE);

    scroller.addEventListener('touchstart', onStart, { passive: true });
    scroller.addEventListener('touchmove', onMove, { passive: false });
    scroller.addEventListener('touchend', onEnd);
    scroller.addEventListener('touchcancel', onCancel);
    return () => {
      scroller.removeEventListener('touchstart', onStart);
      scroller.removeEventListener('touchmove', onMove);
      scroller.removeEventListener('touchend', onEnd);
      scroller.removeEventListener('touchcancel', onCancel);
    };
  }, [scrollerRef]);

  return pull;
}
