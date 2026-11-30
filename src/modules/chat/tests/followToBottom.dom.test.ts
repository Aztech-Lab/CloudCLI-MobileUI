import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { followToBottom } from '@/modules/chat/utils/followToBottom';

/**
 * The ↓ button and the initial scroll share one follower: it stops an iOS
 * fling (scrolling switched off for the first frame), then keeps the pane at
 * its end while rows below still grow, and lets go once the height settles.
 */

let frames: FrameRequestCallback[] = [];
const runFrame = () => {
  const due = frames;
  frames = [];
  due.forEach((callback) => callback(0));
};

const pane = (height: number) => {
  const element = document.createElement('div');
  let scrollHeight = height;
  Object.defineProperty(element, 'scrollHeight', { get: () => scrollHeight });
  return { element, grow: (by: number) => { scrollHeight += by; } };
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
});

afterEach(() => vi.unstubAllGlobals());

it('stops a fling with one frame of no scrolling, then scrolls normally again', () => {
  const { element } = pane(1000);
  followToBottom(element, () => true);
  expect(element.style.overflowY).toBe('hidden');
  expect(element.scrollTop).toBe(1000);
  runFrame();
  expect(element.style.overflowY).toBe('');
});

it('follows the end while it grows, and settles after it stops growing', () => {
  const { element, grow } = pane(1000);
  const settled = vi.fn();
  followToBottom(element, () => true, settled);
  runFrame();
  grow(300);
  runFrame();
  expect(element.scrollTop).toBe(1300);
  runFrame();
  runFrame();
  runFrame();
  expect(settled).toHaveBeenCalledOnce();
  expect(frames).toHaveLength(0);
});

it('lets go as soon as it is no longer wanted, without calling it settled', () => {
  const { element, grow } = pane(1000);
  let wanted = true;
  const settled = vi.fn();
  followToBottom(element, () => wanted, settled);
  wanted = false;
  grow(500);
  runFrame();
  expect(element.scrollTop).toBe(1000);
  expect(settled).not.toHaveBeenCalled();
});

it('stopping restores scrolling at once', () => {
  const { element } = pane(1000);
  const stop = followToBottom(element, () => true);
  stop();
  expect(element.style.overflowY).toBe('');
  expect(frames).toHaveLength(0);
});

it('a touch on the pane hands control back to the reader', () => {
  const { element, grow } = pane(1000);
  const settled = vi.fn();
  followToBottom(element, () => true, settled);
  element.dispatchEvent(new Event('touchstart'));
  grow(400);
  runFrame();
  expect(element.scrollTop).toBe(1000);
  expect(settled).not.toHaveBeenCalled();
  expect(frames).toHaveLength(0);
});
