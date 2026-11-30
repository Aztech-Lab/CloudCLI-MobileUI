import { createRef } from 'react';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { ChatMessage } from '@/shared/types';

/**
 * Every row is first laid out with its real content, so its height is real
 * before the scroll position is restored around it — the only way to keep
 * the reader's place in Safari, which has no scroll anchoring. Only "Load
 * all", too large to lay out at once on a long session, starts its new rows
 * as estimated placeholders.
 *
 * The observer never reports here, so what is mounted is exactly what each
 * row chose on its first commit.
 */

class SilentObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', SilentObserver);
  vi.stubGlobal('ResizeObserver', SilentObserver);
});
afterEach(() => { vi.unstubAllGlobals(); });

const row = (index: number): ChatMessage => ({
  type: 'assistant',
  content: `Message ${index}.`,
  timestamp: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
});
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(from + i));

const noop = () => undefined;
const stable = {
  scrollContainerRef: createRef<HTMLDivElement>(),
  isPinnedToBottom: () => true,
  textareaRef: createRef<HTMLTextAreaElement>(),
  selectedSession: { id: 'session-1' },
  selectedProject: { projectId: 'project-1', name: 'repo', path: '/repo' },
  providerModels: {},
  providerModelCatalog: {},
  providerModelActions: {},
  createDiff: () => [],
  onGrantToolPermission: () => ({ success: true }),
};

function paneProps(chatMessages: ChatMessage[], loadAllJustFinished = false) {
  return {
    ...stable,
    onWheel: noop,
    onTouchMove: noop,
    isLoadingSessionMessages: false,
    chatMessages,
    currentSessionId: 'session-1',
    provider: 'claude',
    setProvider: noop,
    setProviderModel: noop,
    providerModelsLoading: false,
    tasksEnabled: false,
    isTaskMasterInstalled: false,
    onShowAllTasks: null,
    setInput: noop,
    isLoadingMoreMessages: false,
    hasMoreMessages: false,
    totalMessages: chatMessages.length,
    sessionMessagesCount: chatMessages.length,
    visibleMessageCount: 1000,
    visibleMessages: chatMessages,
    loadEarlierMessages: noop,
    revealMessage: noop,
    loadAllMessages: noop,
    allMessagesLoaded: true,
    isLoadingAllMessages: false,
    loadAllJustFinished,
    showLoadAllOverlay: false,
    showRawParameters: false,
    showThinking: true,
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const pane = (chatMessages: ChatMessage[], loadAllJustFinished = false) => (
  <UiPreferencesProvider>
    <ChatMessagesPane {...(paneProps(chatMessages, loadAllJustFinished) as any)} />
  </UiPreferencesProvider>
);
/* eslint-enable @typescript-eslint/no-explicit-any */

const placeholders = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-message-timestamp]')].filter((el) => el.style.height !== '').length;

test('a page of older messages is laid out with real content in the commit that adds it', () => {
  const view = render(pane(rows(1000, 1040)));
  expect(placeholders(view.container)).toBe(0);

  view.rerender(pane(rows(980, 1040)));
  expect(placeholders(view.container)).toBe(0);
});

test('only "Load all" starts its new rows as placeholders', () => {
  const view = render(pane(rows(1000, 1040)));
  view.rerender(pane(rows(0, 1040), true));
  expect(placeholders(view.container)).toBe(1000);
});

test('a reader at the end stays there when the activity tab starts padding the pane', () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const withActivity = (hasActivityIndicator: boolean) => (
    <UiPreferencesProvider>
      <ChatMessagesPane {...({ ...paneProps(rows(0, 5)), hasActivityIndicator } as any)} />
    </UiPreferencesProvider>
  );
  /* eslint-enable @typescript-eslint/no-explicit-any */
  const view = render(withActivity(false));
  const scroller = stable.scrollContainerRef.current as HTMLDivElement;
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1234 });
  scroller.scrollTop = 0;
  view.rerender(withActivity(true));
  expect(scroller.scrollTop).toBe(1234);
});
