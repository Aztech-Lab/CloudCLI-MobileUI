import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useVisualViewportKeyboardOffset } from '@/modules/project-workspace/hooks/useVisualViewportKeyboardOffset';

/**
 * The shell is lifted by what the keyboard covers, on the viewport's resize
 * events only. A status-bar-sized gap (a home-screen app back from the
 * background) is not a keyboard, and the page is never scrolled by us.
 */

class FakeVisualViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
}

let viewport: FakeVisualViewport;
const keyboardHeight = () => document.documentElement.style.getPropertyValue('--keyboard-height');

function Harness() {
  useVisualViewportKeyboardOffset();
  return null;
}

const resizeTo = (height: number) => {
  viewport.height = height;
  act(() => { viewport.dispatchEvent(new Event('resize')); });
};

beforeEach(() => {
  viewport = new FakeVisualViewport();
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal('innerHeight', 800);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.style.removeProperty('--keyboard-height');
});

it('lifts the shell by what the keyboard covers, and drops it when the keyboard goes', () => {
  render(<Harness />);
  resizeTo(500);
  expect(keyboardHeight()).toBe('300px');
  resizeTo(800);
  expect(keyboardHeight()).toBe('0px');
});

it('ignores a status-bar-sized gap (back from the home screen)', () => {
  render(<Harness />);
  resizeTo(753);
  expect(keyboardHeight()).toBe('0px');
});

it('marks the document while the keyboard is up, and clears the mark when it goes', () => {
  const view = render(<Harness />);
  const marked = () => document.documentElement.hasAttribute('data-keyboard-open');
  expect(marked()).toBe(false);
  resizeTo(500);
  expect(marked()).toBe(true);
  resizeTo(800);
  expect(marked()).toBe(false);
  resizeTo(500);
  view.unmount();
  expect(marked()).toBe(false);
});

it('never scrolls the page, and ignores pans', () => {
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  render(<Harness />);
  resizeTo(500);
  viewport.offsetTop = 120;
  act(() => { viewport.dispatchEvent(new Event('scroll')); });
  expect(keyboardHeight()).toBe('300px');
  expect(scrollTo).not.toHaveBeenCalled();
});
