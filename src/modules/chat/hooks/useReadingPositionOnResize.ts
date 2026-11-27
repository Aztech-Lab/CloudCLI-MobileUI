import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

import { captureScrollRestoreState, restoreAnchor } from '@/modules/chat/utils/scrollAnchor';
import type { ScrollRestoreState } from '@/modules/chat/utils/scrollAnchor';

/** How long scrolling must pause before the reading position is taken again. */
const SETTLE_MS = 150;

/** The width the transcript was last laid out at, and where the reader was in that layout. */
type TrackedLayout = { width: number; reading: ScrollRestoreState | null };

/**
 * [local] Keeps the reader's place when the transcript changes width: folding or
 * unfolding an iPhone Duo, rotating a phone, opening the sidebar. Every row
 * reflows to the new width, so the same scrollTop lands on other messages —
 * often on rows not mounted yet, which reads as a blank screen — and Safari
 * has no scroll anchoring to absorb it.
 *
 * The message at the top of the pane is taken whenever scrolling settles (not
 * on every scroll event: that would measure rows during a fling) and put back
 * where it was the moment the width changes, before the frame paints. A pane
 * pinned to the bottom stays pinned. Height-only changes (the keyboard, the
 * toolbar) need nothing: the top of the pane does not move.
 *
 * A hidden tab (`display: none`, as the workspace tabs hide the chat) has zero
 * width. That is neither a resize nor a position worth taking: the layout and
 * reading position from before it hid stay tracked, so a fold made while the
 * reader was on another tab is put right when the chat shows again.
 */
export function useReadingPositionOnResize(
  scrollContainerRef: RefObject<HTMLDivElement>,
  isPinnedToBottom: () => boolean,
  isActive: boolean,
): void {
  // Outlives the effect, which re-runs on every tab switch to pick up the
  // current scroll container.
  const trackedRef = useRef<TrackedLayout>({ width: 0, reading: null });

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return undefined;

    const tracked = trackedRef.current;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    const takeReadingPosition = () => {
      const width = container.clientWidth;
      if (width !== 0 && width === tracked.width) {
        tracked.reading = captureScrollRestoreState(container);
      }
    };
    const followWidth = () => {
      const width = container.clientWidth;
      if (width === 0 || width === tracked.width) return;
      const isFirstLayout = tracked.width === 0;
      tracked.width = width;
      if (isFirstLayout) {
        takeReadingPosition();
      } else if (isPinnedToBottom()) {
        container.scrollTop = container.scrollHeight;
      } else if (tracked.reading) {
        restoreAnchor(container, tracked.reading);
      }
    };
    const onScroll = () => {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(takeReadingPosition, SETTLE_MS);
    };
    const observer = new ResizeObserver(followWidth);

    followWidth();
    takeReadingPosition();
    container.addEventListener('scroll', onScroll, { passive: true });
    observer.observe(container);
    return () => {
      if (settleTimer) clearTimeout(settleTimer);
      container.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [isActive, isPinnedToBottom, scrollContainerRef]);
}
