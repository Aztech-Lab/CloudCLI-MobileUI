import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import type { ChatMessage } from '@/shared/types';
import type { LazyRowObserver } from '@/modules/chat/hooks/useLazyRowObserver';

/**
 * Mounts a transcript row's real content only while the row is near the
 * viewport, and swaps it for a fixed-height placeholder otherwise.
 *
 * The transcript renders every loaded message into the DOM, so "Load all" on a
 * long session used to commit tens of thousands of markdown/tool subtrees at
 * once — a gigabyte-scale tab. The wrapper element here always stays in the
 * DOM (carrying the row's `data-message-timestamp`, so search jumps and scroll
 * anchors keep working against unmounted rows), while the expensive subtree
 * exists only inside a band around the viewport.
 *
 * A row is first laid out with its real content, and only then may the
 * observer swap it for a placeholder of exactly the height it measured. So
 * no row ever changes height under the reader: restoring the scroll position
 * after older messages load measures real rows, and scrolling back through
 * them changes no geometry. That matters most where no browser scroll
 * anchoring absorbs a shift (Safari, so every iPhone). A row with no
 * measurement yet never becomes a placeholder, so there is no estimate.
 */

type LazyMessageRowProps = {
  lazyRows: LazyRowObserver | null;
  /** Mirrors the row's own `data-message-timestamp`, present even while unmounted. */
  timestamp: ChatMessage['timestamp'] | undefined;
  /** Extra classes on the row's own box, which is what the list spaces. */
  className?: string;
  children: ReactNode;
};

export default function LazyMessageRow({
  lazyRows,
  timestamp,
  className,
  children,
}: LazyMessageRowProps) {
  const [isNearViewport, setIsNearViewport] = useState(true);
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  const elementRef = useRef<HTMLDivElement | null>(null);

  const handleNearViewportChange = useCallback((nextIsNearViewport: boolean, bounds: DOMRectReadOnly) => {
    if (!nextIsNearViewport) {
      // Measured now, while the content is still in the DOM, so the
      // placeholder that replaces it occupies exactly the same space. That
      // includes 0px (a hidden thinking row renders nothing) and fractions of
      // a pixel, which offsetHeight would round: a placeholder taller than the
      // content, on a row just past the band's top edge, reaches back into the
      // band, remounts the content, drops out again, and repeats forever where
      // no scroll anchoring absorbs the shift (Safari).
      // The observer's box for this check (useLazyRowObserver). A 0x0 box means
      // the row is not rendered at all (hidden tab), which says nothing about its
      // height, so the last measurement is kept.
      if (bounds.width > 0 || bounds.height > 0) {
        setMeasuredHeight(bounds.height);
      }
    }
    setIsNearViewport(nextIsNearViewport);
  }, []);

  useEffect(() => {
    const element = elementRef.current;
    if (!lazyRows || !element) return undefined;
    return lazyRows.observe(element, handleNearViewportChange);
  }, [lazyRows, handleNearViewportChange]);

  const isMounted = lazyRows === null || isNearViewport || measuredHeight === null;

  return (
    <div
      ref={elementRef}
      data-message-timestamp={timestamp || undefined}
      // flow-root keeps the content's margins inside this box, so the height
      // measured for the placeholder is exactly the space the row takes.
      className={className ? `flow-root ${className}` : 'flow-root'}
      style={isMounted ? undefined : { height: measuredHeight }}
    >
      {isMounted ? children : null}
    </div>
  );
}
