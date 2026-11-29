import { act, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import SidebarPullToRefresh from '@/modules/sidebar/SidebarPullToRefresh';
import {
  isPullArmed,
  isPulling,
  movePull,
  PULL_IDLE,
  PULL_MAX_OFFSET_PX,
  PULL_TRIGGER_PX,
  pullOffset,
  startPull,
} from '@/modules/sidebar/utils/pullToRefresh';
import type { PullState } from '@/modules/sidebar/utils/pullToRefresh';
import type { TouchPoint } from '@/shared/touchGesture';

/**
 * [local] Pull to refresh in the sidebar's list (docs/fork/PWA.md): only from the very
 * top, the axis decided on the first move, refreshing past the threshold.
 */

const ORIGIN = { x: 100, y: 200 };
const moves = (state: PullState, points: TouchPoint[]) => points.reduce(movePull, state);

describe('pull gesture', () => {
  it('starts only with the list at its very top', () => {
    expect(startPull(ORIGIN, 0).phase).toBe('pending');
    expect(startPull(ORIGIN, 1).phase).toBe('ignored');
  });

  it('decides the axis on the first move and keeps it for the whole touch', () => {
    const start = startPull(ORIGIN, 0);
    expect(movePull(start, { x: 100, y: 200 })).toBe(start);

    const down = movePull(start, { x: 103, y: 208 });
    expect(isPulling(down)).toBe(true);
    // A later sideways drift does not turn a pull into a swipe.
    expect(isPulling(movePull(down, { x: 160, y: 210 }))).toBe(true);

    // Sideways first: the swipe-tab / drawer gesture's, never a pull, even if it turns down.
    const sideways = movePull(start, { x: 112, y: 205 });
    expect(sideways.phase).toBe('ignored');
    expect(moves(sideways, [{ x: 112, y: 400 }]).phase).toBe('ignored');

    // Up first: an ordinary scroll.
    expect(movePull(start, { x: 100, y: 190 }).phase).toBe('ignored');
  });

  it('arms past the threshold, and disarms when the finger goes back up', () => {
    const pulling = movePull(startPull(ORIGIN, 0), { x: 100, y: 201 });
    expect(isPullArmed(movePull(pulling, { x: 100, y: 200 + PULL_TRIGGER_PX - 1 }))).toBe(false);
    const armed = movePull(pulling, { x: 100, y: 200 + PULL_TRIGGER_PX });
    expect(isPullArmed(armed)).toBe(true);
    const back = movePull(armed, { x: 100, y: 150 });
    expect(isPullArmed(back)).toBe(false);
    expect(pullOffset(back)).toBe(0);
  });

  it('moves the indicator with resistance, up to a cap', () => {
    const pulling = movePull(startPull(ORIGIN, 0), { x: 100, y: 250 });
    expect(pullOffset(pulling)).toBeGreaterThan(0);
    expect(pullOffset(pulling)).toBeLessThan(50);
    expect(pullOffset(movePull(pulling, { x: 100, y: 2000 }))).toBe(PULL_MAX_OFFSET_PX);
    expect(pullOffset(PULL_IDLE)).toBe(0);
  });
});

function Harness({ onRefresh, isRefreshing = false }: { onRefresh: () => void; isRefreshing?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid="list" style={{ overflow: 'auto' }}>
      <SidebarPullToRefresh scrollerRef={ref} onRefresh={onRefresh} isRefreshing={isRefreshing}>
        <p>rows</p>
      </SidebarPullToRefresh>
    </div>
  );
}

const touch = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }] });
// Where the finger lifted; the pull reads only its state, never this point.
const LIFT = { touches: [], changedTouches: [{ clientX: 100, clientY: 100 }] };

describe('SidebarPullToRefresh', () => {
  it('refreshes once on a pull past the threshold, and holds the list still while pulling', () => {
    const onRefresh = vi.fn();
    const { getByTestId, container } = render(<Harness onRefresh={onRefresh} />);
    const list = getByTestId('list');
    const indicator = () => container.querySelector('[data-slot="pull-to-refresh"]')?.getAttribute('data-state');

    act(() => { fireEvent.touchStart(list, touch(100, 100)); });
    let moveEvent!: boolean;
    act(() => { moveEvent = fireEvent.touchMove(list, touch(100, 110)); });
    expect(moveEvent).toBe(false); // default prevented: no bounce under the pull
    expect(indicator()).toBe('pulling');
    act(() => { fireEvent.touchMove(list, touch(100, 100 + PULL_TRIGGER_PX + 10)); });
    expect(indicator()).toBe('armed');
    act(() => { fireEvent.touchEnd(list, LIFT); });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(indicator()).toBe('idle');
  });

  it('does nothing for a short pull, a cancelled touch, a scrolled list or a running refresh', () => {
    const onRefresh = vi.fn();
    const { getByTestId, rerender } = render(<Harness onRefresh={onRefresh} />);
    const list = getByTestId('list');
    const pull = (end: 'touchEnd' | 'touchCancel' = 'touchEnd') => act(() => {
      fireEvent.touchStart(list, touch(100, 100));
      fireEvent.touchMove(list, touch(100, 110));
      fireEvent.touchMove(list, touch(100, 100 + PULL_TRIGGER_PX + 10));
      fireEvent[end](list, LIFT);
    });

    act(() => {
      fireEvent.touchStart(list, touch(100, 100));
      fireEvent.touchMove(list, touch(100, 140));
      fireEvent.touchEnd(list, LIFT);
    });
    pull('touchCancel');

    Object.defineProperty(list, 'scrollTop', { configurable: true, value: 40 });
    pull();
    Object.defineProperty(list, 'scrollTop', { configurable: true, value: 0 });

    rerender(<Harness onRefresh={onRefresh} isRefreshing />);
    pull();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('moves the list down with the pull, keeps the gap open while refreshing, and closes it after', () => {
    const { getByTestId, container, rerender } = render(<Harness onRefresh={vi.fn()} />);
    const list = getByTestId('list');
    const content = () => container.querySelector<HTMLElement>('[data-slot="pull-to-refresh-content"]')!;
    const indicator = () => container.querySelector<HTMLElement>('[data-slot="pull-to-refresh"]')!;
    expect(content().style.transform).toBe('');

    act(() => {
      fireEvent.touchStart(list, touch(100, 100));
      fireEvent.touchMove(list, touch(100, 160));
    });
    const gap = pullOffset(movePull(startPull({ x: 100, y: 100 }, 0), { x: 100, y: 160 }));
    expect(content().style.transform).toBe(`translateY(${gap}px)`);
    // The indicator sits centred in the gap, above the first row.
    expect(indicator().style.transform).toBe(`translateY(${(gap - 32) / 2}px)`);

    act(() => { fireEvent.touchEnd(list, LIFT); });
    rerender(<Harness onRefresh={vi.fn()} isRefreshing />);
    expect(content().style.transform).toBe('translateY(48px)');
    rerender(<Harness onRefresh={vi.fn()} />);
    expect(content().style.transform).toBe('');
  });
});
