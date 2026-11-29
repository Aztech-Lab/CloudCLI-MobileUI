import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import {
  isPullArmed,
  isPulling,
  movePull,
  PULL_IDLE,
  startPull,
} from '@/modules/sidebar/utils/pullToRefresh';
import type { PullState } from '@/modules/sidebar/utils/pullToRefresh';
import { listenToSingleTouch } from '@/shared/touchGesture';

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

    return listenToSingleTouch(scroller, {
      start: (point) => update(startPull(point, scroller.scrollTop)),
      move: (point, event) => {
        update(movePull(state, point));
        if (isPulling(state) && event.cancelable) event.preventDefault();
      },
      end: () => {
        if (isPullArmed(state)) onRefreshRef.current();
        update(PULL_IDLE);
      },
      // A second finger, or the system took the touch over (a call, the app switcher): no refresh.
      cancel: () => update(PULL_IDLE),
    }, { claimsTouch: true });
  }, [scrollerRef]);

  return pull;
}
