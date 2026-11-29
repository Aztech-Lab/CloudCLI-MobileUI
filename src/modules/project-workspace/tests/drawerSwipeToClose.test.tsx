import { act, fireEvent, render } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useDrawerSwipeToClose } from '@/modules/project-workspace/hooks/useDrawerSwipeToClose';
import {
  DRAWER_CLOSE_RATIO,
  DRAWER_DRAG_IDLE,
  DRAWER_FLICK_VELOCITY,
  DRAWER_TAP_SLOP_PX,
  DRAWER_VELOCITY_WINDOW_MS,
  drawerOffset,
  drawerProgress,
  moveDrawerDrag,
  releaseDrawerDrag,
  releaseVelocity,
  startDrawerDrag,
} from '@/modules/project-workspace/utils/drawerDrag';
import type { DrawerDragState } from '@/modules/project-workspace/utils/drawerDrag';
import type { ScrollerSnapshot } from '@/modules/project-workspace/utils/touchTarget';
import type { TouchSample } from '@/shared/touchGesture';

/**
 * [local] Swipe to close the mobile drawer (docs/fork/GESTURES.md): the axis decided on
 * the first move, the drawer following the finger, and a release that closes past 30%
 * of its width or on a flick, springing back otherwise.
 */

const WIDTH = 340;
const at = (x: number, y: number, t: number): TouchSample => ({ x, y, t });
const ORIGIN = at(300, 300, 0);
const moves = (state: DrawerDragState, points: TouchSample[]) => points.reduce(moveDrawerDrag, state);
const start = (scrollers: readonly ScrollerSnapshot[] | null = []) => startDrawerDrag(ORIGIN, WIDTH, scrollers);

describe('drawer drag gesture', () => {
  it('starts pending; a field under the finger is never a drag', () => {
    expect(start().phase).toBe('pending');
    expect(start(null).phase).toBe('ignored');
  });

  it('decides the axis on the first move and keeps it for the whole touch', () => {
    const pending = start();
    expect(moveDrawerDrag(pending, at(300, 300, 5))).toBe(pending);

    const left = moveDrawerDrag(pending, at(292, 304, 16));
    expect(left.phase).toBe('dragging');
    // A later vertical drift does not hand the touch back to the list.
    expect(moves(left, [at(280, 400, 32)]).phase).toBe('dragging');

    // Right, down and up first: never a drag, even if the finger then goes left.
    for (const first of [at(310, 302, 16), at(301, 310, 16), at(299, 290, 16)]) {
      const other = moveDrawerDrag(pending, first);
      expect(other.phase).toBe('ignored');
      expect(moves(other, [at(100, 300, 200)]).phase).toBe('ignored');
    }
  });

  it('never claims a first move that the pull to refresh claims', () => {
    // The pull's claim (sidebar/utils/pullToRefresh.ts): down and mostly vertical.
    const pullClaims = (dx: number, dy: number) => dy > 0 && dy >= Math.abs(dx);
    for (let dx = -12; dx <= 12; dx += 1) {
      for (let dy = -12; dy <= 12; dy += 1) {
        const drawer = moveDrawerDrag(start(), at(ORIGIN.x + dx, ORIGIN.y + dy, 16));
        expect(drawer.phase === 'dragging' && pullClaims(dx, dy)).toBe(false);
      }
    }
  });

  it('leaves a leftward drag to a scroller under the finger that can still scroll that way', () => {
    const element = document.createElement('div');
    const scrollable: ScrollerSnapshot = { element, scrollLeft: 0, canScroll: { next: true, previous: false } };
    const atEnd: ScrollerSnapshot = { element, scrollLeft: 0, canScroll: { next: false, previous: true } };
    expect(moveDrawerDrag(start([scrollable]), at(280, 300, 16)).phase).toBe('ignored');
    expect(moveDrawerDrag(start([atEnd]), at(280, 300, 16)).phase).toBe('dragging');
  });

  it('moves the drawer with the finger, never right of open or past closed', () => {
    const dragging = moves(start(), [at(290, 300, 16), at(200, 300, 32)]);
    expect(drawerOffset(dragging)).toBe(-100);
    expect(drawerProgress(dragging)).toBeCloseTo(100 / WIDTH);
    expect(drawerOffset(moves(dragging, [at(400, 300, 48)]))).toBe(0);
    expect(drawerOffset(moves(dragging, [at(-500, 300, 48)]))).toBe(-WIDTH);
    expect(drawerOffset(DRAWER_DRAG_IDLE)).toBe(0);
    expect(drawerProgress(start())).toBe(0);
  });

  it('measures the release velocity over the last moments of the drag only', () => {
    expect(releaseVelocity([at(300, 0, 0), at(200, 0, 100)])).toBe(-1);
    expect(releaseVelocity([at(300, 0, 5)])).toBe(0);
    // A fast start then a long pause: the old samples fall out of the window.
    const paused = moves(start(), [at(250, 300, 10), at(100, 300, 40), at(100, 300, 40 + DRAWER_VELOCITY_WINDOW_MS + 200)]);
    expect(paused.phase === 'dragging' && releaseVelocity(paused.samples)).toBe(0);
  });

  describe('release', () => {
    // A slow drag: 1 px per 16 ms frame at the end, well under the flick speed.
    const slowDragTo = (x: number) => moves(start(), [at(299, 300, 16), at(x + 2, 300, 1000), at(x + 1, 300, 1016)]);
    const threshold = ORIGIN.x - WIDTH * DRAWER_CLOSE_RATIO;

    it('closes past 30% of the width and springs back short of it', () => {
      expect(releaseDrawerDrag(slowDragTo(threshold - 5), at(threshold - 5, 300, 1032))).toBe('close');
      expect(releaseDrawerDrag(slowDragTo(threshold + 20), at(threshold + 20, 300, 1032))).toBe('restore');
    });

    it('closes on a leftward flick from any distance', () => {
      const flick = moves(start(), [at(295, 300, 10), at(280, 300, 20)]);
      const speed = DRAWER_FLICK_VELOCITY * 2;
      expect(releaseDrawerDrag(flick, at(280 - speed * 10, 300, 30))).toBe('close');
    });

    it('springs back when the finger flicks back to the right past the threshold', () => {
      const back = moves(start(), [at(290, 300, 10), at(120, 300, 400), at(140, 300, 410)]);
      expect(releaseDrawerDrag(back, at(160, 300, 420))).toBe('restore');
    });

    it('reads a lift near where the finger landed as a tap, and anything else as nothing', () => {
      expect(releaseDrawerDrag(start(), at(303, 304, 120))).toBe('tap');
      const scrolled = moveDrawerDrag(start(), at(300, 200, 50));
      expect(releaseDrawerDrag(scrolled, at(300, 200, 60))).toBe('none');
      expect(releaseDrawerDrag(moveDrawerDrag(start(), at(301, 303, 20)), at(ORIGIN.x + DRAWER_TAP_SLOP_PX - 1, 300, 60))).toBe('tap');
      expect(releaseDrawerDrag(DRAWER_DRAG_IDLE, ORIGIN)).toBe('none');
    });
  });
});

function Drawer({ onClose }: { onClose: () => void }) {
  const overlay = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(true);
  useDrawerSwipeToClose({ overlay, panel, backdrop, open, onClose: () => { onClose(); setOpen(false); } });
  return (
    <div ref={overlay} data-testid="overlay" data-state={open ? 'open' : 'closed'}>
      <button ref={backdrop} data-testid="backdrop" type="button" />
      <div ref={panel} data-testid="panel"><p data-testid="row">row</p></div>
    </div>
  );
}

const finger = (x: number, y: number) => ({ clientX: x, clientY: y });

describe('useDrawerSwipeToClose', () => {
  afterEach(() => vi.restoreAllMocks());

  function setup() {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const onClose = vi.fn();
    const view = render(<Drawer onClose={onClose} />);
    vi.spyOn(view.getByTestId('panel'), 'getBoundingClientRect').mockReturnValue({ width: WIDTH } as DOMRect);
    const step = (ms: number) => { now += ms; };
    return { ...view, onClose, step };
  }

  it('makes the panel follow the finger and fades the dim with it, then closes past the threshold', () => {
    const { getByTestId, onClose, step } = setup();
    const row = getByTestId('row');
    const panel = getByTestId('panel');
    const backdrop = getByTestId('backdrop');

    fireEvent.touchStart(row, { touches: [finger(300, 300)] });
    step(16);
    let notCancelled!: boolean;
    act(() => { notCancelled = fireEvent.touchMove(row, { touches: [finger(290, 302)] }); });
    expect(notCancelled).toBe(false); // the list does not scroll under a drag
    step(400);
    fireEvent.touchMove(row, { touches: [finger(130, 305)] });
    expect(panel.style.transform).toBe('translateX(-170px)');
    expect(Number(backdrop.style.opacity)).toBeCloseTo(1 - 170 / WIDTH);
    expect(panel.style.transition).toBe('none');

    step(16);
    act(() => { fireEvent.touchEnd(row, { touches: [], changedTouches: [finger(129, 305)] }); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(getByTestId('overlay').dataset.state).toBe('closed');
    // Once closed, the stylesheet owns the pose again.
    expect(panel.style.transform).toBe('');
    expect(backdrop.style.opacity).toBe('');
  });

  it('springs back on a short slow drag, handing the pose back to the stylesheet', () => {
    const { getByTestId, onClose, step } = setup();
    const row = getByTestId('row');
    const panel = getByTestId('panel');
    fireEvent.touchStart(row, { touches: [finger(300, 300)] });
    step(16);
    fireEvent.touchMove(row, { touches: [finger(295, 300)] });
    step(600);
    fireEvent.touchMove(row, { touches: [finger(260, 300)] });
    expect(panel.style.transform).toBe('translateX(-40px)');
    step(16);
    fireEvent.touchEnd(row, { touches: [], changedTouches: [finger(260, 300)] });
    expect(onClose).not.toHaveBeenCalled();
    expect(panel.style.transform).toBe('');
    expect(panel.style.transition).toBe('');
  });

  it('closes on a tap on the dim and swallows the click iOS would send after it', () => {
    const { getByTestId, onClose, step } = setup();
    const backdrop = getByTestId('backdrop');
    fireEvent.touchStart(backdrop, { touches: [finger(400, 300)] });
    step(80);
    let notCancelled!: boolean;
    act(() => { notCancelled = fireEvent.touchEnd(backdrop, { touches: [], changedTouches: [finger(402, 301)] }); });
    expect(notCancelled).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('springs back when a second finger lands mid-drag, and ignores that touch to its end', () => {
    const { getByTestId, onClose, step } = setup();
    const row = getByTestId('row');
    const panel = getByTestId('panel');
    const backdrop = getByTestId('backdrop');
    fireEvent.touchStart(row, { touches: [finger(300, 300)] });
    step(16);
    fireEvent.touchMove(row, { touches: [finger(200, 300)] });
    expect(panel.style.transform).toBe('translateX(-100px)');

    fireEvent.touchStart(row, { touches: [finger(200, 300), finger(250, 400)] });
    expect(panel.style.transform).toBe('');
    expect(backdrop.style.opacity).toBe('');
    step(16);
    expect(fireEvent.touchMove(row, { touches: [finger(100, 300)] })).toBe(true);
    expect(panel.style.transform).toBe('');
    fireEvent.touchEnd(row, { touches: [], changedTouches: [finger(100, 300)] });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('leaves taps inside the panel and vertical scrolls alone', () => {
    const { getByTestId, onClose, step } = setup();
    const row = getByTestId('row');
    fireEvent.touchStart(row, { touches: [finger(200, 300)] });
    step(80);
    expect(fireEvent.touchEnd(row, { touches: [], changedTouches: [finger(200, 300)] })).toBe(true);

    fireEvent.touchStart(row, { touches: [finger(200, 300)] });
    step(16);
    expect(fireEvent.touchMove(row, { touches: [finger(198, 260)] })).toBe(true);
    step(16);
    fireEvent.touchEnd(row, { touches: [], changedTouches: [finger(190, 150)] });
    expect(onClose).not.toHaveBeenCalled();
    expect(getByTestId('panel').style.transform).toBe('');
  });
});
