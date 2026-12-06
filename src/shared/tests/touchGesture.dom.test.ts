import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { dominantDirection, listenToSingleTouch, TAP_SLOP_PX } from '@/shared/touchGesture';

/**
 * [local] The touch plumbing every gesture shares (docs/fork/GESTURES.md): the first-move
 * axis rule and the one-finger listener.
 */

describe('dominantDirection', () => {
  const O = { x: 100, y: 100 };
  const at = (dx: number, dy: number) => dominantDirection(O, { x: O.x + dx, y: O.y + dy });

  it('names the larger component of the movement, vertical winning a tie', () => {
    expect(at(0, 0)).toBeNull();
    expect(at(-8, 3)).toBe('left');
    expect(at(8, -3)).toBe('right');
    expect(at(3, 8)).toBe('down');
    expect(at(-3, -8)).toBe('up');
    expect(at(5, 5)).toBe('down');
    expect(at(-5, -5)).toBe('up');
  });

  it('gives every first move exactly one direction, so two gestures never claim the same one', () => {
    // The pull claims 'down' (dy > 0, dy >= |dx|); the drawer claims 'left' (dx < 0, -dx > |dy|).
    for (let dx = -12; dx <= 12; dx += 1) {
      for (let dy = -12; dy <= 12; dy += 1) {
        const direction = at(dx, dy);
        expect(direction === 'down').toBe(dy > 0 && dy >= Math.abs(dx));
        expect(direction === 'left').toBe(dx < 0 && -dx > Math.abs(dy));
      }
    }
  });
});

describe('listenToSingleTouch', () => {
  afterEach(() => vi.restoreAllMocks());

  const finger = (x: number, y: number) => ({ clientX: x, clientY: y });

  function setup(claimsTouch = false) {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const element = document.createElement('div');
    const handlers = { start: vi.fn(), move: vi.fn(), end: vi.fn(), cancel: vi.fn() };
    const stop = listenToSingleTouch(element, handlers, { claimsTouch });
    return { element, handlers, stop, step: (ms: number) => { now += ms; } };
  }

  it('reports one finger from landing to lifting, sampled in client px and performance time', () => {
    const { element, handlers, step } = setup();
    fireEvent.touchStart(element, { touches: [finger(10, 20)] });
    step(16);
    fireEvent.touchMove(element, { touches: [finger(12, 25)] });
    step(16);
    fireEvent.touchEnd(element, { touches: [], changedTouches: [finger(14, 30)] });
    expect(handlers.start.mock.calls[0][0]).toEqual({ x: 10, y: 20, t: 0 });
    expect(handlers.move.mock.calls[0][0]).toEqual({ x: 12, y: 25, t: 16 });
    expect(handlers.end.mock.calls[0][0]).toEqual({ x: 14, y: 30, t: 32 });
    expect(handlers.cancel).not.toHaveBeenCalled();
  });

  it('ends the touch through cancel when a second finger lands, and stays out until all lift', () => {
    const { element, handlers } = setup();
    fireEvent.touchStart(element, { touches: [finger(10, 20)] });
    fireEvent.touchStart(element, { touches: [finger(10, 20), finger(50, 60)] });
    expect(handlers.cancel).toHaveBeenCalledTimes(1);
    fireEvent.touchMove(element, { touches: [finger(12, 22)] });
    fireEvent.touchEnd(element, { touches: [], changedTouches: [finger(12, 22)] });
    expect(handlers.move).not.toHaveBeenCalled();
    expect(handlers.end).not.toHaveBeenCalled();

    // A second finger that landed elsewhere shows up in the move's touch list.
    fireEvent.touchStart(element, { touches: [finger(10, 20)] });
    fireEvent.touchMove(element, { touches: [finger(12, 22), finger(80, 90)] });
    expect(handlers.cancel).toHaveBeenCalledTimes(2);
    expect(handlers.move).not.toHaveBeenCalled();
  });

  it('never starts on a two-finger landing, and cancels on touchcancel only while tracking', () => {
    const { element, handlers } = setup();
    fireEvent.touchStart(element, { touches: [finger(10, 20), finger(50, 60)] });
    fireEvent.touchCancel(element, { touches: [] });
    expect(handlers.start).not.toHaveBeenCalled();
    expect(handlers.cancel).not.toHaveBeenCalled();
    fireEvent.touchStart(element, { touches: [finger(10, 20)] });
    fireEvent.touchCancel(element, { touches: [] });
    expect(handlers.cancel).toHaveBeenCalledTimes(1);
  });

  it('lets a claiming gesture prevent the default of moves and releases, and removes its listeners', () => {
    const passive = setup(false);
    passive.handlers.move.mockImplementation((_s, event: TouchEvent) => event.preventDefault());
    fireEvent.touchStart(passive.element, { touches: [finger(10, 20)] });
    // A passive listener cannot cancel the event.
    expect(fireEvent.touchMove(passive.element, { touches: [finger(10, 40)] })).toBe(true);

    const claiming = setup(true);
    claiming.handlers.move.mockImplementation((_s, event: TouchEvent) => event.preventDefault());
    claiming.handlers.end.mockImplementation((_s, event: TouchEvent) => event.preventDefault());
    fireEvent.touchStart(claiming.element, { touches: [finger(10, 20)] });
    expect(fireEvent.touchMove(claiming.element, { touches: [finger(10, 40)] })).toBe(false);
    expect(fireEvent.touchEnd(claiming.element, { touches: [], changedTouches: [finger(10, 40)] })).toBe(false);

    claiming.stop();
    fireEvent.touchStart(claiming.element, { touches: [finger(10, 20)] });
    expect(claiming.handlers.start).toHaveBeenCalledTimes(1);
  });

  describe('a tap a gesture claimed', () => {
    function claimingSetup() {
      const view = setup(true);
      const row = document.createElement('button');
      view.element.appendChild(row);
      const clicks = vi.fn();
      row.addEventListener('click', clicks);
      // Like the pull and the drawer: the first move, however small, is claimed.
      view.handlers.move.mockImplementation((_s, event: TouchEvent) => event.preventDefault());
      return { ...view, row, clicks };
    }

    it('still clicks what the finger landed on, once, when it lifts within the tap slop', () => {
      const { row, clicks } = claimingSetup();
      fireEvent.touchStart(row, { touches: [finger(100, 100)] });
      fireEvent.touchMove(row, { touches: [finger(102, 103)] });
      // The touchend's default is prevented, so the browser sends no click of its own.
      expect(fireEvent.touchEnd(row, { touches: [], changedTouches: [finger(103, 104)] })).toBe(false);
      expect(clicks).toHaveBeenCalledTimes(1);
    });

    it('sends nothing once the finger strayed past the slop, even if it came back', () => {
      const { row, clicks } = claimingSetup();
      fireEvent.touchStart(row, { touches: [finger(100, 100)] });
      fireEvent.touchMove(row, { touches: [finger(100, 100 + TAP_SLOP_PX + 30)] });
      fireEvent.touchMove(row, { touches: [finger(101, 101)] });
      expect(fireEvent.touchEnd(row, { touches: [], changedTouches: [finger(101, 101)] })).toBe(true);
      expect(clicks).not.toHaveBeenCalled();
    });

    it('leaves an unclaimed tap, and one whose release the gesture claimed, to the browser', () => {
      const unclaimed = setup(true);
      const clicks = vi.fn();
      unclaimed.element.addEventListener('click', clicks);
      fireEvent.touchStart(unclaimed.element, { touches: [finger(100, 100)] });
      fireEvent.touchMove(unclaimed.element, { touches: [finger(102, 101)] });
      expect(fireEvent.touchEnd(unclaimed.element, { touches: [], changedTouches: [finger(102, 101)] })).toBe(true);
      expect(clicks).not.toHaveBeenCalled();

      const released = claimingSetup();
      released.handlers.end.mockImplementation((_s, event: TouchEvent) => event.preventDefault());
      fireEvent.touchStart(released.row, { touches: [finger(100, 100)] });
      fireEvent.touchMove(released.row, { touches: [finger(102, 101)] });
      fireEvent.touchEnd(released.row, { touches: [], changedTouches: [finger(102, 101)] });
      expect(released.clicks).not.toHaveBeenCalled();
    });
  });
});
