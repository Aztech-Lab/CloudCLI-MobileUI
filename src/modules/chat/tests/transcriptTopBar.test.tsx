import { createRef } from 'react';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useTranscriptTopBar } from '@/modules/chat/hooks/useTranscriptTopBar';

/**
 * The transcript's top bar takes room in the pane: its height is the pane's scroll
 * padding, so revealed messages land below it, and a pane pinned to the bottom stays
 * pinned when the bar grows (a task starts) or shrinks.
 */

const observers: Array<() => void> = [];
class StubResizeObserver {
  constructor(private readonly callback: () => void) { observers.push(() => this.callback()); }
  observe() {}
  disconnect() {}
}
const notifyResize = () => observers.forEach((notify) => notify());

beforeEach(() => vi.stubGlobal('ResizeObserver', StubResizeObserver));
afterEach(() => {
  observers.length = 0;
  vi.unstubAllGlobals();
});

function setup(pinned: boolean) {
  const size = { bar: 44 };
  const bar = document.createElement('div');
  Object.defineProperty(bar, 'offsetHeight', { get: () => size.bar });
  const pane = document.createElement('div');
  Object.defineProperty(pane, 'scrollHeight', { get: () => 3000 + size.bar });
  const paneRef = createRef<HTMLDivElement>() as { current: HTMLDivElement };
  paneRef.current = pane;
  const view = renderHook(() => useTranscriptTopBar(bar, paneRef, () => pinned));
  return { size, pane, view };
}

it("makes the bar's height the pane's scroll padding, and takes it back on unmount", () => {
  const { size, pane, view } = setup(false);
  expect(pane.style.getPropertyValue('--transcript-top-inset')).toBe('44px');
  size.bar = 96;
  notifyResize();
  expect(pane.style.getPropertyValue('--transcript-top-inset')).toBe('96px');
  view.unmount();
  expect(pane.style.getPropertyValue('--transcript-top-inset')).toBe('');
});

it('keeps a pinned pane at the bottom when the bar grows, and leaves other readers alone', () => {
  const pinned = setup(true);
  pinned.pane.scrollTop = 2500;
  pinned.size.bar = 96;
  notifyResize();
  expect(pinned.pane.scrollTop).toBe(3096);

  observers.length = 0;
  const reading = setup(false);
  reading.pane.scrollTop = 1200;
  reading.size.bar = 96;
  notifyResize();
  expect(reading.pane.scrollTop).toBe(1200);
});

it('does nothing without a bar (an empty transcript)', () => {
  const pane = document.createElement('div');
  const paneRef = createRef<HTMLDivElement>() as { current: HTMLDivElement };
  paneRef.current = pane;
  renderHook(() => useTranscriptTopBar(null, paneRef, () => true));
  expect(pane.style.getPropertyValue('--transcript-top-inset')).toBe('');
});
