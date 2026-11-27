import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import '@/modules/i18n';
import ComposerSendMenu from '@/modules/chat/composer/ComposerSendMenu';

/**
 * The send menu's Steer row: while a turn is written, a provider that can take
 * a message into the running turn gets a row for it right under Queue. It is
 * gated by the capability like the side-question row, and only a turn being
 * written has anything to steer — background-only work does not.
 *
 * [local] Where steering is what a send does, the trigger itself steers on a tap
 * (as steer-by-default.js did on top of the build) and the menu opens on a
 * long-press or a right-click.
 */

const renderMenu = (
  state: 'responding' | 'background',
  { supportsSteering = true, hasInput = true }: { supportsSteering?: boolean; hasInput?: boolean } = {},
) => {
  const onSelect = vi.fn<(choice: string) => void>();
  render(
    <ComposerSendMenu
      state={state}
      hasInput={hasInput}
      supportsSideQuestions
      supportsSteering={supportsSteering}
      onSelect={onSelect}
    />,
  );
  return { onSelect };
};

const trigger = () => screen.getByRole('button', { name: 'Send options' });

/** Right-click: opens the menu in every state. */
const open = () => {
  fireEvent.contextMenu(trigger());
  return screen.getByRole('menu');
};

// jsdom has no PointerEvent, and the Event it falls back to drops `button`;
// a MouseEvent carries it, and React reads pointer events from either.
const pointer = (type: 'pointerdown' | 'pointerup') =>
  fireEvent(trigger(), new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));

/** A finger on the trigger for `ms`, then lifted: the browser's pointer events and the click that ends them. */
const press = (ms: number) => {
  pointer('pointerdown');
  act(() => {
    vi.advanceTimersByTime(ms);
  });
  pointer('pointerup');
  fireEvent.click(trigger(), { detail: 1 });
};

const labels = (menu: HTMLElement) => Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
  .map((row) => (row.textContent ?? '').replace(/(Queue|Send now|Send anyway|Send|Side question|Stop).*/s, '$1'));

const row = (menu: HTMLElement, label: string) => {
  const found = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'))
    .find((candidate) => (candidate.textContent ?? '').startsWith(label));
  assert.ok(found, `the menu has a "${label}" row`);
  return found;
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// [local] Steering is what a plain send does during a turn, so its row (named
// Send, carrying the Enter hint) comes first, then Send now, then Queue.
test('while a turn is written, Send (steer) and Send now come before Queue and report their choice', () => {
  const { onSelect } = renderMenu('responding');
  const menu = open();

  assert.deepEqual(labels(menu), ['Send', 'Send now', 'Queue', 'Side question', 'Stop']);
  assert.match(row(menu, 'Send').textContent ?? '', /Read at the next tool call/);
  assert.match(row(menu, 'Send').textContent ?? '', /↵/);
  assert.doesNotMatch(row(menu, 'Queue').textContent ?? '', /↵/, 'Enter no longer queues');
  assert.match(row(menu, 'Send now').textContent ?? '', /moves to the background/);

  fireEvent.click(row(menu, 'Send'));
  assert.deepEqual(onSelect.mock.calls, [['steer']]);
});

test('Send now reports its own choice', () => {
  const { onSelect } = renderMenu('responding');
  fireEvent.click(row(open(), 'Send now'));
  assert.deepEqual(onSelect.mock.calls, [['sendNow']]);
});

test('a provider that cannot steer gets no Steer row', () => {
  renderMenu('responding', { supportsSteering: false });

  assert.deepEqual(labels(open()), ['Queue', 'Side question', 'Stop']);
});

test('background-only work has no turn to steer, so the row is left out', () => {
  renderMenu('background');

  assert.deepEqual(labels(open()), ['Queue', 'Side question', 'Send anyway']);
});

test('without input, Send and Send now are disabled like Queue', () => {
  const { onSelect } = renderMenu('responding', { hasInput: false });
  const menu = open();

  for (const label of ['Send', 'Send now']) {
    const steer = row(menu, label) as HTMLButtonElement;
    assert.ok(steer.disabled || steer.getAttribute('aria-disabled') === 'true');
    fireEvent.click(steer);
  }
  assert.equal(onSelect.mock.calls.length, 0);
});

test('while a turn can be steered, a tap on the trigger steers and opens nothing', () => {
  vi.useFakeTimers();
  const { onSelect } = renderMenu('responding');

  press(120);

  assert.deepEqual(onSelect.mock.calls, [['steer']]);
  assert.equal(screen.queryByRole('menu'), null);
});

test('Enter or Space on the focused trigger steers too', () => {
  const { onSelect } = renderMenu('responding');

  fireEvent.click(trigger(), { detail: 0 });

  assert.deepEqual(onSelect.mock.calls, [['steer']]);
});

test('a long-press opens the menu while the finger is down, and lifting it sends nothing', () => {
  vi.useFakeTimers();
  const { onSelect } = renderMenu('responding');

  pointer('pointerdown');
  act(() => {
    vi.advanceTimersByTime(449);
  });
  assert.equal(screen.queryByRole('menu'), null);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  assert.ok(screen.getByRole('menu'), 'the menu is open before the finger lifts');

  pointer('pointerup');
  fireEvent.click(trigger(), { detail: 1 });

  assert.ok(screen.getByRole('menu'), 'the click that ends the hold leaves the menu open');
  assert.equal(onSelect.mock.calls.length, 0);

  fireEvent.click(row(screen.getByRole('menu'), 'Queue'));
  assert.deepEqual(onSelect.mock.calls, [['queue']]);
});

test('the next tap after a long-press steers again', () => {
  vi.useFakeTimers();
  const { onSelect } = renderMenu('responding');

  press(600);
  assert.equal(onSelect.mock.calls.length, 0);
  press(100);

  assert.deepEqual(onSelect.mock.calls, [['steer']]);
});

test('a right-click opens the menu and keeps the browser menu away', () => {
  const { onSelect } = renderMenu('responding');

  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
  fireEvent(trigger(), event);

  assert.ok(event.defaultPrevented);
  assert.ok(screen.getByRole('menu'));
  assert.equal(onSelect.mock.calls.length, 0);
});

test('a tap opens the menu where there is nothing to steer', () => {
  for (const [state, options] of [
    ['background', {}],
    ['responding', { supportsSteering: false }],
    ['responding', { hasInput: false }],
  ] as const) {
    const { onSelect } = renderMenu(state, options);
    fireEvent.click(trigger(), { detail: 1 });
    assert.ok(screen.getByRole('menu'), `${state} ${JSON.stringify(options)} opens the menu`);
    assert.equal(onSelect.mock.calls.length, 0);
    cleanup();
  }
});

test('a hold on the trigger never brings up the iOS callout or a text selection', () => {
  renderMenu('responding');

  assert.match(trigger().className, /\[-webkit-touch-callout:none\]/);
  assert.match(trigger().className, /\bselect-none\b/);
});
