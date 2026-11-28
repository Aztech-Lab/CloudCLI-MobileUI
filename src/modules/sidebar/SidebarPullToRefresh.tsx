import { RefreshCw } from 'lucide-react';
import { useCallback } from 'react';
import type { ReactNode, RefObject } from 'react';

import { usePullToRefresh } from '@/modules/sidebar/hooks/usePullToRefresh';
import { isPullArmed, isPulling, PULL_TRIGGER_PX, pullOffset } from '@/modules/sidebar/utils/pullToRefresh';
import { cn } from '@/shared/utils';

type SidebarPullToRefreshProps = {
  scrollerRef: RefObject<HTMLElement | null>;
  onRefresh: () => void;
  isRefreshing: boolean;
  /** The list. It moves down with the pull, and the indicator sits in the gap above it. */
  children: ReactNode;
};

/** The gap held open above the list while a refresh runs, and the indicator's size. */
const REFRESHING_GAP_PX = 48;
const INDICATOR_PX = 32;

/**
 * [local] Pull to refresh for the sidebar's list (docs/fork/PWA.md), rendered inside the
 * scroller around the list. The list moves down with the finger, iOS style, and a small
 * round indicator sits centred in the gap it opens above the first row; while a refresh
 * runs the gap stays open, and both slide back when it ends. Its own component, so a pull
 * re-renders only it: the list is its `children`, an element it receives unchanged, so
 * React does not re-render the rows either.
 */
export default function SidebarPullToRefresh({ scrollerRef, onRefresh, isRefreshing, children }: SidebarPullToRefreshProps) {
  const refreshUnlessRunning = useCallback(() => {
    if (!isRefreshing) onRefresh();
  }, [isRefreshing, onRefresh]);
  const pull = usePullToRefresh(scrollerRef, refreshUnlessRunning);

  const pulling = isPulling(pull);
  const armed = isPullArmed(pull);
  const gap = pulling ? pullOffset(pull) : isRefreshing ? REFRESHING_GAP_PX : 0;
  // Any refresh of the list shows here while it runs, the header button's too.
  const visible = pulling || isRefreshing;
  const progress = isPulling(pull) ? Math.min(1, pull.travel / PULL_TRIGGER_PX) : 1;
  // Follows the finger while pulling; eases back otherwise, unless motion is reduced.
  const settle = !pulling && 'transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none';

  return (
    <>
      <div aria-hidden className="pointer-events-none sticky top-0 z-20 h-0">
        <div
          data-slot="pull-to-refresh"
          data-state={isRefreshing ? 'refreshing' : armed ? 'armed' : pulling ? 'pulling' : 'idle'}
          className={cn('mx-auto flex items-center justify-center rounded-full border border-border bg-card shadow-sm', settle)}
          style={{
            width: INDICATOR_PX,
            height: INDICATOR_PX,
            // Centred in the gap; above the scroller's top edge (clipped) while the gap is smaller.
            transform: `translateY(${(gap - INDICATOR_PX) / 2}px)`,
            opacity: visible ? Math.max(0.35, progress) : 0,
          }}
        >
          <RefreshCw
            className={cn(
              'h-4 w-4',
              armed || isRefreshing ? 'text-primary' : 'text-muted-foreground',
              isRefreshing && 'motion-safe:animate-spin',
            )}
            style={pulling ? { transform: `rotate(${Math.round(progress * 270)}deg)` } : undefined}
          />
        </div>
      </div>
      {/* No transform at rest: a transformed box would be the containing block of the
          list's sticky project headers. */}
      <div data-slot="pull-to-refresh-content" className={cn(settle)} style={{ transform: gap > 0 ? `translateY(${gap}px)` : undefined }}>
        {children}
      </div>
    </>
  );
}
