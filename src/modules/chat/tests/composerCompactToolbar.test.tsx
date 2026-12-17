import { act, render } from '@testing-library/react';
import { useRef } from 'react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import frChat from '@/modules/i18n/locales/fr/chat.json';
import { DEFAULT_EFFORT_VALUE } from '@/shared/constants';
import type { ProviderModelOption, ServerEvent } from '@/shared/types';

/**
 * A composer toolbar without room for every label on one row turns compact:
 * the model without its effort, the mode's short name, the plan usage's
 * percent alone. The room is the footer's, not the viewport's: a Duo spanned
 * across both screens is wider than `sm` with a composer narrower than a phone's.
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

const { ComposerCompactContext, nextCompact, useComposerFit } = await import('@/modules/chat/composer/composerFit');
const { default: ComposerPermissionMenu } = await import('@/modules/chat/composer/ComposerPermissionMenu');
const { default: ComposerModelMenu } = await import('@/modules/chat/composer/ComposerModelMenu');
const { default: PlanUsagePill } = await import('@/modules/chat/composer/PlanUsagePill');
const { PromptInputFooter, PromptInputTools } = await import('@/modules/chat/composer/PromptInput');

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await act(async () => { await i18n.changeLanguage('en'); });
});

// ─── The labels ─────────────────────────────────────────────────────────

const inToolbar = (compact: boolean, control: ReactNode) =>
  render(<ComposerCompactContext.Provider value={compact}>{control}</ComposerCompactContext.Provider>);

const modeControl = (permissionMode: 'default' | 'auto' = 'default') => (
  <ComposerPermissionMenu
    permissionMode={permissionMode}
    permissionModes={['default', 'auto', 'plan']}
    onSelectPermissionMode={() => {}}
    providerLabel="Claude"
  />
);

const OPUS_EFFORTS = [{ value: 'medium' }, { value: 'high' }];
const OPUS: ProviderModelOption = {
  value: 'claude-opus-5-5',
  label: 'Opus 5.5',
  effort: { default: 'high', values: OPUS_EFFORTS },
};

const modelControl = (
  <ComposerModelMenu
    effort={DEFAULT_EFFORT_VALUE}
    effortOptions={OPUS_EFFORTS}
    onSelectEffort={() => {}}
    model={OPUS.value}
    modelOptions={[OPUS]}
    onSelectModel={() => {}}
    modelsLoading={false}
  />
);

test('a compact toolbar names the mode by its short name, and says the full one to a screen reader', () => {
  const { getByRole } = inToolbar(true, modeControl('auto'));
  expect(getByRole('button').textContent).toBe('Auto');
  expect(getByRole('button').getAttribute('aria-label')).toMatch(/^Auto Mode: /);
});

test('a full toolbar names the mode in full', () => {
  expect(inToolbar(false, modeControl()).getByRole('button').textContent).toBe('Default Mode');
});

test('the mode is always named, never left as an icon', () => {
  expect(render(modeControl()).getByRole('button').textContent).toBe('Default Mode');
});

test('a language with short names uses its own', async () => {
  await act(async () => { await i18n.changeLanguage('zh-CN'); });
  expect(inToolbar(true, modeControl()).getByRole('button').textContent).toBe('默认');
});

test('a language without short names keeps its full name, never English', async () => {
  await act(async () => { await i18n.changeLanguage('fr'); });
  expect(inToolbar(true, modeControl()).getByRole('button').textContent).toBe(frChat.codex.modes.default);
});

test('a compact toolbar names the model alone; a full one adds the effort', () => {
  const compact = inToolbar(true, modelControl);
  expect(compact.getByRole('button').textContent).toBe('Opus 5.5');
  compact.unmount();
  expect(inToolbar(false, modelControl).getByRole('button').textContent).toBe('Opus 5.5· high');
});

const sendUsage = () => act(() => {
  socket.listeners.forEach((listener) => listener({
    kind: 'plan_usage',
    provider: 'codex',
    usage: { fiveHour: { utilization: 38, resetsAt: Date.now() + (2 * 60 + 14) * 60_000 - 1000 }, observedAt: Date.now() },
  }));
});

test('a compact toolbar reads the plan usage as its percent alone; a full one adds the countdown', () => {
  const compact = inToolbar(true, <PlanUsagePill provider="codex" />);
  sendUsage();
  expect(compact.container.querySelector('[data-slot="plan-usage"]')?.textContent).toBe('38%');
  compact.unmount();

  const full = inToolbar(false, <PlanUsagePill provider="codex" />);
  sendUsage();
  expect(full.container.querySelector('[data-slot="plan-usage"]')?.textContent).toBe('38% · 2h14m');
});

// ─── The decision ───────────────────────────────────────────────────────

test('a full toolbar stays full while it fits, and turns compact when it does not', () => {
  expect(nextCompact({ compact: false, room: 500, needed: 500, saving: null })).toBe(false);
  expect(nextCompact({ compact: false, room: 500, needed: 501, saving: null })).toBe(true);
});

test('a compact toolbar returns to full only with room for the clear button to spare', () => {
  // Compact needs 380 and full 480: full fits at 480, but returns only at 516.
  expect(nextCompact({ compact: true, room: 500, needed: 380, saving: 100 })).toBe(true);
  expect(nextCompact({ compact: true, room: 516, needed: 380, saving: 100 })).toBe(false);
});

test('a compact toolbar that does not know how much full needs tries full', () => {
  expect(nextCompact({ compact: true, room: 300, needed: 380, saving: null })).toBe(false);
});

// ─── The hook, over a footer laid out the way the real one measures ─────

// jsdom has no layout. The tools are 80px; the actions are 400px with full
// labels and 300px compact. A width change reaches the hook through its
// ResizeObserver, as a resize or a keystroke would.
const layout = { room: 0, tools: 80, fullActions: 400, compactActions: 300 };
const observers = new Set<{ callback: () => void }>();

const layOut = (changes: Partial<typeof layout>) => {
  Object.assign(layout, changes);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
    return this.matches('[data-slot="prompt-input-footer"]') ? layout.room : 0;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const compact = this.querySelector('[data-compact="true"]') !== null;
    const actions = compact ? layout.compactActions : layout.fullActions;
    const width = this.matches('[data-slot="prompt-input-tools"]') ? layout.tools
      : this.matches('[data-slot="prompt-input-actions"]') ? actions
        : 0;
    return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 32, width, height: 32, toJSON: () => ({}) };
  });
  vi.stubGlobal('ResizeObserver', class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; }
    observe() { observers.add(this); }
    disconnect() { observers.delete(this); }
  });
};

const resize = (changes: Partial<typeof layout>) => act(() => {
  Object.assign(layout, changes);
  [...observers].forEach((observer) => observer.callback());
});

function Toolbar({ contentKey }: { contentKey: string }) {
  const footerRef = useRef<HTMLDivElement | null>(null);
  const compact = useComposerFit(footerRef, contentKey);
  return (
    <PromptInputFooter ref={footerRef}>
      <PromptInputTools />
      <div data-slot="prompt-input-actions">
        <span data-testid="density" data-compact={String(compact)} />
      </div>
    </PromptInputFooter>
  );
}

const density = (view: ReturnType<typeof render>) => view.getByTestId('density').dataset.compact;

test('the toolbar follows the footer\'s room, with a margin on the way back', () => {
  // 594px is the composer of a Duo spanned across both screens (890px wide).
  layOut({ room: 594 });
  const view = render(<Toolbar contentKey="opus|high|auto" />);
  expect(density(view)).toBe('false');

  resize({ room: 442 });
  expect(density(view)).toBe('true');

  // Full (480) would fit at 490, but the first keystroke's clear button would flip it back.
  resize({ room: 490 });
  expect(density(view)).toBe('true');

  resize({ room: 520 });
  expect(density(view)).toBe('false');
});

test('a toolbar that starts in a narrow footer is compact from its first paint', () => {
  layOut({ room: 366 });
  expect(density(render(<Toolbar contentKey="opus|high|auto" />))).toBe('true');
});

test('a change of model, effort or mode while compact tries full again', () => {
  layOut({ room: 442, fullActions: 400 });
  const view = render(<Toolbar contentKey="opus|xhigh|auto" />);
  expect(density(view)).toBe('true');

  // A shorter effort makes the full toolbar fit.
  layout.fullActions = 340;
  view.rerender(<Toolbar contentKey="opus|low|auto" />);
  expect(density(view)).toBe('false');
});

test('a footer in a hidden tab keeps its last decision', () => {
  layOut({ room: 442, fullActions: 400 });
  const view = render(<Toolbar contentKey="opus|high|auto" />);
  resize({ room: 0 });
  expect(density(view)).toBe('true');
});
