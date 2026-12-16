import assert from 'node:assert/strict';

import { createRef } from 'react';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { ChatMessage } from '@/shared/types';

/**
 * A provider run flushes roughly ten times a second, and every flush re-renders
 * the transcript with a fresh array. Only the row that grew should cost a
 * render; the collapsed activities above it must bail out of their memo.
 *
 * Counted through the render-context hook every transcript row calls at the top
 * of its body, which is the cheapest place to observe "this component's body
 * ran" without wrapping the components under test.
 */
let rowRenders = 0;
vi.mock('@/modules/chat/context/TranscriptRenderContext', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useIsExportingTranscript: () => {
      rowRenders += 1;
      return false;
    },
  };
});

const TOOL_RUN_LENGTH = 3;
const ACTIVITY_COUNT = 4;

const toolRow = (index: number, call: number): ChatMessage => ({
  type: 'tool',
  content: '',
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, index, call)).toISOString(),
  isToolUse: true,
  toolName: 'Read',
  toolInput: JSON.stringify({ file_path: `/src/file-${index}-${call}.ts` }),
});

const assistantRow = (index: number): ChatMessage => ({
  type: 'assistant',
  content: `Reviewed batch ${index}.`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, index, 59)).toISOString(),
});

/** Runs of calls, each folded into one activity row, with the replies between them. */
function buildHistory(): ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let index = 0; index < ACTIVITY_COUNT; index += 1) {
    for (let call = 0; call < TOOL_RUN_LENGTH; call += 1) {
      rows.push(toolRow(index, call));
    }
    rows.push(assistantRow(index));
  }
  return rows;
}

// The transcript's top bar observes its own height; nothing here resizes.
class SilentResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => { vi.stubGlobal('ResizeObserver', SilentResizeObserver); });
afterEach(() => { vi.unstubAllGlobals(); });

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

function paneProps(chatMessages: ChatMessage[]) {
  return {
    ...stable,
    onWheel: noop,
    onTouchMove: noop,
    isLoadingSessionMessages: false,
    // A stream tick happens while the run is in flight.
    isProcessing: true,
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
    visibleMessages: chatMessages,
    revealMessage: noop,
    loadAllMessages: noop,
    allMessagesLoaded: true,
    isLoadingAllMessages: false,
    loadAllJustFinished: false,
    showLoadAllOverlay: false,
    showRawParameters: false,
    showThinking: true,
  };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const pane = (chatMessages: ChatMessage[]) => (
  <UiPreferencesProvider>
    <ChatMessagesPane {...(paneProps(chatMessages) as any)} />
  </UiPreferencesProvider>
);
/* eslint-enable @typescript-eslint/no-explicit-any */

test('a stream tick re-renders the growing row, not the collapsed activities above it', { timeout: 30_000 }, () => {
  const history = buildHistory();
  let streaming: ChatMessage = {
    type: 'assistant',
    content: 'Here',
    timestamp: '2026-01-01T00:10:00.000Z',
  };

  const view = render(pane([...history, streaming]));
  assert.equal(
    view.container.querySelectorAll('[data-slot="activity"] > [data-slot="activity-summary"][aria-expanded="false"]').length,
    ACTIVITY_COUNT,
    'the fixture must actually fold its tool runs into activities',
  );

  const perFlush: number[] = [];
  for (let flush = 1; flush <= 3; flush += 1) {
    streaming = { ...streaming, content: `${streaming.content} token${flush}` };
    const before = rowRenders;
    view.rerender(pane([...history, streaming]));
    perFlush.push(rowRenders - before);
  }

  assert.deepEqual(
    perFlush,
    [1, 1, 1],
    `only the streaming row may re-render per flush; got ${JSON.stringify(perFlush)}`,
  );
});
