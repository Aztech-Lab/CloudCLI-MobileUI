import { createRef } from 'react';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useReadingPositionOnResize } from '@/modules/chat/hooks/useReadingPositionOnResize';

/**
 * The reader's place across a width change, and the hidden chat tab: the
 * workspace tabs hide it with display:none, which reports zero width and zero
 * rects. That must neither count as a resize nor replace the reading position,
 * or showing the tab again would jump to the first message.
 *
 * Model: two rows. At 400px row A spans 0–1000 and row B 1000–1400; at 800px
 * they reflow to 0–500 and 500–700. Hidden, every rect is zero.
 */

const observers: Array<() => void> = [];
class StubResizeObserver {
  constructor(private readonly callback: () => void) { observers.push(() => this.callback()); }
  observe() {}
  disconnect() {}
}
const notifyResize = () => observers.forEach((notify) => notify());

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', StubResizeObserver);
});
afterEach(() => {
  observers.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LAYOUTS: Record<number, Array<{ top: number; height: number }>> = {
  400: [{ top: 0, height: 1000 }, { top: 1000, height: 400 }],
  800: [{ top: 0, height: 500 }, { top: 500, height: 200 }],
};
const rect = (top: number, height: number) => ({ top, height, bottom: top + height }) as DOMRect;

function transcript() {
  const pane = { width: 400, height: 600 };
  const container = document.createElement('div');
  Object.defineProperty(container, 'clientWidth', { get: () => pane.width });
  Object.defineProperty(container, 'clientHeight', { get: () => (pane.width ? pane.height : 0) });
  Object.defineProperty(container, 'scrollHeight', { get: () => 2000 });
  container.getBoundingClientRect = () => (pane.width ? rect(0, 600) : rect(0, 0));
  [0, 1].forEach((index) => {
    const row = document.createElement('div');
    row.className = 'chat-message';
    row.getBoundingClientRect = () => {
      if (!pane.width) return rect(0, 0);
      const { top, height } = LAYOUTS[pane.width][index];
      return rect(top - container.scrollTop, height);
    };
    container.appendChild(row);
  });
  document.body.appendChild(container);
  const ref = createRef<HTMLDivElement>() as { current: HTMLDivElement };
  ref.current = container;
  return { container, ref, pane };
}

function scrollTo(container: HTMLDivElement, top: number) {
  container.scrollTop = top;
  container.dispatchEvent(new Event('scroll'));
  vi.advanceTimersByTime(200);
}

const notPinned = () => false;

it('puts a reader partway through a message back at the same share after the width changes', () => {
  const { container, ref, pane } = transcript();
  renderHook(() => useReadingPositionOnResize(ref, notPinned, true));
  // Row B starts 100px above the pane: a quarter of its 400px read.
  scrollTo(container, 1100);

  pane.width = 800;
  notifyResize();
  // A quarter of B's 200px above the edge: B's top at -50, so 500 + 50.
  expect(container.scrollTop).toBe(550);
});

it('treats hiding the tab as no resize and keeps the place taken before it hid', () => {
  const { container, ref, pane } = transcript();
  const { rerender } = renderHook(
    ({ isActive }) => useReadingPositionOnResize(ref, notPinned, isActive),
    { initialProps: { isActive: true } },
  );
  scrollTo(container, 1100);

  pane.width = 0;
  notifyResize();
  rerender({ isActive: false });
  scrollTo(container, 1100);
  expect(container.scrollTop).toBe(1100);

  pane.width = 400;
  notifyResize();
  rerender({ isActive: true });
  expect(container.scrollTop).toBe(1100);
});

it('puts right a fold made while the reader was on another tab', () => {
  const { container, ref, pane } = transcript();
  const { rerender } = renderHook(
    ({ isActive }) => useReadingPositionOnResize(ref, notPinned, isActive),
    { initialProps: { isActive: true } },
  );
  scrollTo(container, 1100);

  pane.width = 0;
  notifyResize();
  rerender({ isActive: false });
  scrollTo(container, 1100);

  pane.width = 800;
  rerender({ isActive: true });
  notifyResize();
  expect(container.scrollTop).toBe(550);
});

it('keeps a pane pinned to the bottom pinned', () => {
  const { container, ref, pane } = transcript();
  renderHook(() => useReadingPositionOnResize(ref, () => true, true));
  scrollTo(container, 1100);

  pane.width = 800;
  notifyResize();
  expect(container.scrollTop).toBe(2000);
});

it('keeps a pane pinned to the bottom there when the keyboard shrinks it from below', () => {
  const { container, ref, pane } = transcript();
  renderHook(() => useReadingPositionOnResize(ref, () => true, true));
  scrollTo(container, 1400);

  pane.height = 300;
  notifyResize();
  expect(container.scrollTop).toBe(2000);
});

it('leaves a reader elsewhere where they are on a height-only change', () => {
  const { container, ref, pane } = transcript();
  renderHook(() => useReadingPositionOnResize(ref, notPinned, true));
  scrollTo(container, 1100);

  pane.height = 300;
  notifyResize();
  expect(container.scrollTop).toBe(1100);
});
