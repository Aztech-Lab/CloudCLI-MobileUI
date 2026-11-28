import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Tooltip, TOUCH_LONG_PRESS_MS, TOUCH_TOOLTIP_MS } from '@/shared/ui/Tooltip';

/**
 * Tooltips are a hover affordance. A mouse keeps them as before; a tap never opens one
 * (iOS fires pointerenter and compatibility mouse events on every tap), and a long press
 * shows one that goes away by itself.
 */

const label = () => document.body.querySelector('.whitespace-nowrap');

function setup() {
  const view = render(
    <Tooltip content="Source Control">
      <button type="button">icon</button>
    </Tooltip>,
  );
  return { trigger: view.getByRole('button'), ...view };
}

describe('Tooltip', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens on mouse hover after the delay and closes when the mouse leaves', () => {
    const { trigger } = setup();
    fireEvent.pointerOver(trigger, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(400); });
    expect(label()?.textContent).toBe('Source Control');
    fireEvent.pointerOut(trigger, { pointerType: 'mouse' });
    expect(label()).toBeNull();
  });

  it('never opens from a tap, including the mouse events iOS sends after it', () => {
    const { trigger } = setup();
    fireEvent.pointerOver(trigger, { pointerType: 'touch' });
    fireEvent.touchStart(trigger);
    act(() => { vi.advanceTimersByTime(80); });
    fireEvent.touchEnd(trigger);
    fireEvent.mouseOver(trigger);
    fireEvent.mouseEnter(trigger);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(label()).toBeNull();
  });

  it('shows on a long press and hides by itself after the finger lifts', () => {
    const { trigger } = setup();
    fireEvent.touchStart(trigger);
    act(() => { vi.advanceTimersByTime(TOUCH_LONG_PRESS_MS); });
    expect(label()).not.toBeNull();
    fireEvent.touchEnd(trigger);
    act(() => { vi.advanceTimersByTime(TOUCH_TOOLTIP_MS - 10); });
    expect(label()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(20); });
    expect(label()).toBeNull();
  });

  it('hides on the next tap anywhere, and a scroll cancels a long press', () => {
    const { trigger } = setup();
    fireEvent.touchStart(trigger);
    act(() => { vi.advanceTimersByTime(TOUCH_LONG_PRESS_MS); });
    fireEvent.touchEnd(trigger);
    fireEvent.pointerDown(document.body);
    expect(label()).toBeNull();

    fireEvent.touchStart(trigger);
    fireEvent.touchMove(trigger);
    act(() => { vi.advanceTimersByTime(TOUCH_LONG_PRESS_MS * 2); });
    expect(label()).toBeNull();
  });
});
