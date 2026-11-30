import assert from 'node:assert/strict';

import { act, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import ActivityIndicator from '@/modules/chat/composer/ActivityIndicator';
import type { SessionActivity } from '@/shared/types';

/**
 * When the activity clears, the tab stays up with the last activity while it
 * animates out, then unmounts; an activity that comes back meanwhile takes over.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const activity = (statusText: string): SessionActivity => ({
  statusText,
  canInterrupt: true,
  startedAt: Date.now(),
});

const surface = (container: HTMLElement) => container.firstElementChild as HTMLElement | null;

test('a cleared activity animates out with its last text, then unmounts', () => {
  const view = render(<ActivityIndicator activity={activity('Reading files')} />);
  assert.ok(surface(view.container)?.classList.contains('chat-activity-enter'));

  view.rerender(<ActivityIndicator activity={null} />);
  assert.ok(surface(view.container)?.classList.contains('chat-activity-exit'));
  assert.match(view.container.textContent ?? '', /Reading files/);

  act(() => {
    vi.advanceTimersByTime(300);
  });
  assert.equal(view.container.firstElementChild, null);
});

test('an activity that returns during the exit replaces the old one at once', () => {
  const view = render(<ActivityIndicator activity={activity('Reading files')} />);
  view.rerender(<ActivityIndicator activity={null} />);
  view.rerender(<ActivityIndicator activity={activity('Writing code')} />);

  assert.ok(surface(view.container)?.classList.contains('chat-activity-enter'));
  assert.match(view.container.textContent ?? '', /Writing code/);

  act(() => {
    vi.advanceTimersByTime(300);
  });
  assert.match(view.container.textContent ?? '', /Writing code/, 'the exit timer of the old activity does not fire');
});

test('a new activity shows on the render that brings it', () => {
  const view = render(<ActivityIndicator activity={activity('Reading files')} />);
  view.rerender(<ActivityIndicator activity={activity('Writing code')} />);
  assert.match(view.container.textContent ?? '', /Writing code/);
});
