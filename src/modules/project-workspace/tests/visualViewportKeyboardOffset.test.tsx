import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useVisualViewportKeyboardOffset } from '@/modules/project-workspace/hooks/useVisualViewportKeyboardOffset';

/**
 * The shell is lifted by what the keyboard covers — and only by a keyboard. A
 * home-screen app back from the background reports a status-bar-sized gap
 * with nothing focused; read as a keyboard it lifted the app and left a blank
 * strip at the bottom of the screen.
 */

class FakeVisualViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
}

let viewport: FakeVisualViewport;
const keyboardHeight = () => document.documentElement.style.getPropertyValue('--keyboard-height');

function Harness() {
  useVisualViewportKeyboardOffset();
  return <textarea aria-label="composer" />;
}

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

it('ignores a status-bar-sized gap with nothing focused (back from the home screen)', () => {
  render(<Harness />);
  viewport.height = 753;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(keyboardHeight()).toBe('0px');
});

it('lifts the shell by what the keyboard covers while typing', () => {
  const view = render(<Harness />);
  act(() => { (view.getByLabelText('composer') as HTMLTextAreaElement).focus(); });
  viewport.height = 500;
  act(() => { viewport.dispatchEvent(new Event('resize')); });
  expect(keyboardHeight()).toBe('300px');
});

it('takes off how far iOS panned the page', () => {
  const view = render(<Harness />);
  act(() => { (view.getByLabelText('composer') as HTMLTextAreaElement).focus(); });
  viewport.height = 500;
  viewport.offsetTop = 100;
  act(() => { viewport.dispatchEvent(new Event('scroll')); });
  expect(keyboardHeight()).toBe('200px');
});

it('puts back a page iOS left panned once the keyboard is gone', () => {
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  const view = render(<Harness />);
  const composer = view.getByLabelText('composer') as HTMLTextAreaElement;
  act(() => { composer.focus(); });
  viewport.offsetTop = 40;
  act(() => { composer.blur(); });
  expect(keyboardHeight()).toBe('0px');
  expect(scrollTo).toHaveBeenCalledWith(0, 0);
});
