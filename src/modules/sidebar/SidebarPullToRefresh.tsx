import { RefreshCw } from 'lucide-react';
import { useCallback } from 'react';
import type { RefObject } from 'react';

import { usePullToRefresh } from '@/modules/sidebar/hooks/usePullToRefresh';
import { isPullArmed, isPulling, PULL_TRIGGER_PX, pullOffset } from '@/modules/sidebar/utils/pullToRefresh';
import { cn } from '@/shared/utils';

type SidebarPullToRefreshProps = {
  scrollerRef: RefObject<HTMLElement | null>;
  onRefresh: () => void;
  isRefreshing: boolean;
};

/** The indicator's resting place while a refresh runs, and its size. */
const REFRESHING_OFFSET_PX = 12;
const INDICATOR_PX = 32;

/**
 * [local] Pull to refresh for the sidebar's list (docs/fork/PWA.md), rendered as the
 * scroller's first child: a zero-height sticky row, so the list's layout is untouched,
 * holding a small round indicator that follows the finger down. Its own component, so
 * a pull re-renders only the indicator, never the list.
 */
export default function SidebarPullToRefresh({ scrollerRef, onRefresh, isRefreshing }: SidebarPullToRefreshProps) {
  const refreshUnlessRunning = useCallback(() => {
    if (!isRefreshing) onRefresh();
  }, [isRefreshing, onRefresh]);
  const pull = usePullToRefresh(scrollerRef, refreshUnlessRunning);

  const pulling = isPulling(pull);
  const armed = isPullArmed(pull);
  const offset = isRefreshing && !pulling ? REFRESHING_OFFSET_PX : pullOffset(pull) - INDICATOR_PX / 2;
  // Any refresh of the list shows here while it runs, the header button's too.
  const visible = pulling || isRefreshing;
  const progress = isPulling(pull) ? Math.min(1, pull.travel / PULL_TRIGGER_PX) : 1;

  return (
    <div aria-hidden className="pointer-events-none sticky top-0 z-20 h-0">
      <div
        data-slot="pull-to-refresh"
        data-state={isRefreshing ? 'refreshing' : armed ? 'armed' : pulling ? 'pulling' : 'idle'}
        className={cn(
          'mx-auto flex items-center justify-center rounded-full border border-border bg-card shadow-sm',
          // Follows the finger while pulling; eases back otherwise, unless motion is reduced.
          !pulling && 'transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none',
        )}
        style={{
          width: INDICATOR_PX,
          height: INDICATOR_PX,
          transform: `translateY(${visible ? offset : -INDICATOR_PX - 8}px)`,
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
  );
}
