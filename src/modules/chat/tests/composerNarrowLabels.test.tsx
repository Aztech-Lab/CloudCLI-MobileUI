import { act, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import frChat from '@/modules/i18n/locales/fr/chat.json';
import type { ServerEvent } from '@/shared/types';

/**
 * On a phone (below `sm`) the composer's toolbar row must hold attach,
 * commands, the model, the mode, the plan usage and the send key on one line.
 * The room comes from the mode, which reads in its short name where the
 * language has one, and from the plan usage, which reads its percent alone
 * (the countdown is a tap away).
 */

const socket = vi.hoisted(() => ({ listeners: new Set<(event: ServerEvent) => void>() }));

vi.mock('@/shared/context/WebSocketContext', () => ({
  useWebSocket: () => ({
    isConnected: true,
    sendMessage: () => {},
    subscribe: (listener: (event: ServerEvent) => void) => {
      socket.listeners.add(listener);
      return () => socket.listeners.delete(listener);
    },
  }),
}));

const originalMatchMedia = window.matchMedia;
beforeAll(() => {
  window.matchMedia = ((media: string) => ({
    matches: media === '(max-width: 639px)',
    media,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});
afterAll(() => {
  window.matchMedia = originalMatchMedia;
});
afterEach(async () => {
  await act(async () => { await i18n.changeLanguage('en'); });
});

const { default: ComposerPermissionMenu } = await import('@/modules/chat/composer/ComposerPermissionMenu');
const { default: PlanUsagePill } = await import('@/modules/chat/composer/PlanUsagePill');

const renderMode = () => render(
  <ComposerPermissionMenu
    permissionMode="default"
    permissionModes={['default', 'plan']}
    onSelectPermissionMode={() => {}}
    providerLabel="Claude"
  />,
);

test('the mode reads in its short name', () => {
  const { getByRole } = renderMode();
  expect(getByRole('button').textContent).toBe('Ask');
  expect(getByRole('button').getAttribute('aria-label')).toMatch(/^Default Mode: /);
});

test('a language with short names uses its own', async () => {
  await act(async () => { await i18n.changeLanguage('zh-CN'); });
  expect(renderMode().getByRole('button').textContent).toBe('默认');
});

test('a language without short names keeps its full name, never English', async () => {
  await act(async () => { await i18n.changeLanguage('fr'); });
  expect(renderMode().getByRole('button').textContent).toBe(frChat.codex.modes.default);
});

test('the plan usage reads its percent alone', () => {
  const { container } = render(<PlanUsagePill provider="codex" />);
  act(() => {
    socket.listeners.forEach((listener) => listener({
      kind: 'plan_usage',
      provider: 'codex',
      usage: { fiveHour: { utilization: 38, resetsAt: Date.now() + (2 * 60 + 14) * 60_000 - 1000 }, observedAt: Date.now() },
    }));
  });
  expect(container.querySelector('[data-slot="plan-usage"]')?.textContent).toBe('38%');
});
