import assert from 'node:assert/strict';

import { act, render } from '@testing-library/react';
import { Component } from 'react';
import type { ReactNode } from 'react';
import { test, vi } from 'vitest';

import { lazyComponent } from '@/shared/lazyComponent';
import { reloadOnStaleChunk } from '@/shared/staleChunkReload';

/**
 * After a deploy, an open page asks for chunks of the build it was loaded from, which the server
 * no longer has. Vite reports each failed load as `vite:preloadError`; the page reloads once onto
 * the new build, and a reload that did not cure it is not repeated within a short window.
 */

const preloadError = () => new Event('vite:preloadError', { cancelable: true });

const setup = () => {
  const target = new EventTarget();
  const stored = new Map<string, string>();
  let clock = 1_000_000;
  const reload = vi.fn();
  const stop = reloadOnStaleChunk({
    target: target as unknown as Window,
    storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); } },
    now: () => clock,
    reload,
  });
  const fire = () => {
    const event = preloadError();
    target.dispatchEvent(event);
    return event;
  };
  return { fire, reload, stop, advance: (ms: number) => { clock += ms; } };
};

test('a failed chunk reloads the page once and stops Vite from throwing', () => {
  const { fire, reload } = setup();

  const event = fire();

  assert.equal(reload.mock.calls.length, 1);
  assert.equal(event.defaultPrevented, true);
});

test('a failure soon after that reload is let through to the error boundary instead of looping', () => {
  const { fire, reload, advance } = setup();
  fire();

  advance(3_000);
  const again = fire();

  assert.equal(reload.mock.calls.length, 1);
  assert.equal(again.defaultPrevented, false);
});

test('a failure well after the last attempt reloads again', () => {
  const { fire, reload, advance } = setup();
  fire();

  advance(60_000);
  const later = fire();

  assert.equal(reload.mock.calls.length, 2);
  assert.equal(later.defaultPrevented, true);
});

test('the listener is removed by the function it returns', () => {
  const { fire, reload, stop } = setup();
  stop();

  fire();

  assert.equal(reload.mock.calls.length, 0);
});

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <p>boundary</p> : this.props.children;
  }
}

test('a lazy component whose chunk resolves to nothing while the page reloads keeps waiting', async () => {
  // What Vite's helper hands back once a preloadError listener has called preventDefault.
  const Panel = lazyComponent(() => Promise.resolve(undefined as unknown as { default: () => ReactNode }), { preload: 'render' });

  const { container } = render(<Boundary><Panel /></Boundary>);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  assert.equal(container.textContent, '');
});
