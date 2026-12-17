import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import '@/modules/i18n';
import type { ServerEvent } from '@/shared/types';

/**
 * The composer's plan-usage pill: subscribes to its provider over the chat
 * socket while it is mounted, shows the server's `plan_usage` frames for that
 * provider only, and counts down on its own.
 */

const socket = vi.hoisted(() => ({
  listeners: new Set<(event: ServerEvent) => void>(),
  sent: [] as unknown[],
  isConnected: true,
}));

vi.mock('@/shared/context/WebSocketContext', () => ({
  useWebSocket: () => ({
    isConnected: socket.isConnected,
    sendMessage: (message: unknown) => { socket.sent.push(message); },
    subscribe: (listener: (event: ServerEvent) => void) => {
      socket.listeners.add(listener);
      return () => socket.listeners.delete(listener);
    },
  }),
}));

const { default: PlanUsagePill } = await import('@/modules/chat/composer/PlanUsagePill');

const MIN = 60 * 1000;
const NOW = new Date('2026-11-29T12:00:00Z').getTime();

const push = (fiveHour: unknown, observedAt = NOW, provider = 'claude') => act(() => {
  socket.listeners.forEach((listener) => listener({ kind: 'plan_usage', provider, usage: { fiveHour, observedAt } }));
});

const pill = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-slot="composer-plan-usage-pill"]');

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  socket.listeners.clear();
  socket.sent.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

test('subscribes to its provider while mounted and shows nothing until a value arrives', () => {
  const { container, unmount } = render(<PlanUsagePill provider="claude" />);
  expect(socket.sent).toEqual([{ type: 'plan-usage.subscribe', provider: 'claude' }]);
  expect(pill(container)).toBeNull();
  unmount();
  expect(socket.sent).toEqual([
    { type: 'plan-usage.subscribe', provider: 'claude' },
    { type: 'plan-usage.unsubscribe', provider: 'claude' },
  ]);
});

test('a Codex session shows the Codex figure, a Claude session Claude\'s', () => {
  const { container, rerender } = render(<PlanUsagePill provider="codex" />);
  push({ utilization: 38, resetsAt: NOW + 134 * MIN }, NOW, 'claude');
  expect(pill(container)).toBeNull();
  push({ utilization: 12, resetsAt: NOW + 4 * 60 * MIN }, NOW, 'codex');
  expect(pill(container)?.textContent).toContain('12% · 4h00m');
  push({ utilization: 90, resetsAt: NOW + 10 * MIN }, NOW, 'claude');
  expect(pill(container)?.textContent).toContain('12% · 4h00m');

  socket.sent.length = 0;
  rerender(<PlanUsagePill provider="claude" />);
  expect(socket.sent).toEqual([
    { type: 'plan-usage.unsubscribe', provider: 'codex' },
    { type: 'plan-usage.subscribe', provider: 'claude' },
  ]);
  expect(pill(container)).toBeNull();
  push({ utilization: 38, resetsAt: NOW + 134 * MIN }, NOW, 'claude');
  expect(pill(container)?.textContent).toContain('38% · 2h14m');
});

test('reads percent and countdown, and ticks down on its own', () => {
  const { container } = render(<PlanUsagePill provider="claude" />);
  push({ utilization: 38, resetsAt: NOW + 2 * 60 * MIN + 14 * MIN });
  expect(pill(container)?.textContent).toContain('38% · 2h14m');
  expect(pill(container)?.dataset.level).toBe('normal');

  act(() => { vi.advanceTimersByTime(MIN); });
  expect(pill(container)?.textContent).toContain('38% · 2h13m');
});

test('percent and countdown sit in their own slots, for a theme that rings the number', () => {
  const { container } = render(<PlanUsagePill provider="claude" />);
  push({ utilization: 38, resetsAt: NOW + 2 * 60 * MIN + 14 * MIN });
  const slot = (name: string) => pill(container)?.querySelector(`[data-slot="${name}"]`)?.textContent;
  expect(slot('plan-usage-percent')).toBe('38%');
  expect(slot('plan-usage-unit')).toBe('%');
  expect(slot('plan-usage-countdown')).toBe('2h14m');
});

test('takes the accent above 80%, the limit reading like any other value', () => {
  const { container } = render(<PlanUsagePill provider="claude" />);
  push({ utilization: 80, resetsAt: NOW + 42 * MIN });
  expect(pill(container)?.className).not.toContain('text-primary');

  push({ utilization: 85, resetsAt: NOW + 42 * MIN });
  expect(pill(container)?.className).toContain('text-primary');
  expect(pill(container)?.textContent).toContain('85% · 42m');

  push({ utilization: 100, resetsAt: NOW + 65 * MIN });
  expect(pill(container)?.className).toContain('text-primary');
  expect(pill(container)?.textContent).toContain('100% · 1h05m');
});

test('goes away at the reset, and shows nothing for a stale value', () => {
  const { container } = render(<PlanUsagePill provider="claude" />);
  push({ utilization: 38, resetsAt: NOW + 30_000 });
  expect(pill(container)).not.toBeNull();
  act(() => { vi.advanceTimersByTime(30_000); });
  expect(pill(container)).toBeNull();

  push({ utilization: 38, resetsAt: Date.now() + 60 * MIN }, Date.now() - 6 * 60 * MIN);
  expect(pill(container)).toBeNull();
});

test('a tap shows the percent, the countdown and the reset time; a tap outside closes it', () => {
  const { container } = render(<><PlanUsagePill provider="claude" /><p>outside</p></>);
  push({ utilization: 38, resetsAt: NOW + 2 * 60 * MIN + 14 * MIN });
  const panel = () => document.querySelector('[data-slot="plan-usage-panel"]');
  expect(panel()).toBeNull();

  fireEvent.click(pill(container)!);
  expect(pill(container)?.getAttribute('aria-expanded')).toBe('true');
  expect(panel()?.textContent).toContain('38% used');
  expect(panel()?.textContent).toContain('Resets in 2h14m');

  fireEvent.pointerDown(screen.getByText('outside'));
  expect(panel()).toBeNull();
});
