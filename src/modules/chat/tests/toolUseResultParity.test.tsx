import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import '@/modules/i18n';
import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { loadMarkdownChunks } from '@/modules/chat/transcript/markdownChunks';
import { readBackgroundTaskId } from '@/modules/chat/utils/backgroundTasks';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { NormalizedMessage, ToolUseResultSummary } from '@/shared/types';
import { pickToolUseResult } from '@shared/toolUseResult';

/**
 * The server sends a tool's structured result cut down to the fields the client reads
 * (docs/fork/TOOL_RESULT_PAYLOAD.md). For every tool type, a card drawn from what the server
 * sends must be the card drawn from the whole result: same markup with every section expanded,
 * on the history shape (the result attached to its call) and the live one (a result row of its
 * own). The fixtures are the server tests' (`expected` is what the server sends, which they
 * check it does).
 */

type ToolUseResultFixture = {
  name: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  content: string;
  toolUseResult: Record<string, unknown>;
  expected: ToolUseResultSummary | null;
};

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const FIXTURES: ToolUseResultFixture[] = JSON.parse(
  fs.readFileSync(path.join(REPO, 'server/shared/tests/fixtures/tool-use-results.json'), 'utf8'),
);

const base = { sessionId: 'session-1', provider: 'claude' as const };

const historyRows = (fixture: ToolUseResultFixture, toolUseResult: unknown): NormalizedMessage[] => [{
  ...base,
  id: 'call',
  timestamp: '2026-11-29T10:00:00.000Z',
  kind: 'tool_use',
  toolName: fixture.toolName,
  toolId: 'toolu_1',
  toolInput: fixture.toolInput,
  toolResult: { content: fixture.content, isError: false, toolUseResult: toolUseResult as ToolUseResultSummary },
}];

const liveRows = (fixture: ToolUseResultFixture, toolUseResult: unknown): NormalizedMessage[] => [
  { ...base, id: 'call', timestamp: '2026-11-29T10:00:00.000Z', kind: 'tool_use', toolName: fixture.toolName, toolId: 'toolu_1', toolInput: fixture.toolInput },
  { ...base, id: 'result', timestamp: '2026-11-29T10:00:01.000Z', kind: 'tool_result', toolId: 'toolu_1', content: fixture.content, isError: false, toolUseResult: toolUseResult as ToolUseResultSummary },
];

/** The markup of the card the rows draw, with every collapsed section opened. */
const expandedMarkup = (rows: NormalizedMessage[]): string => {
  const [message] = normalizedToChatMessages(rows);
  const { container, unmount } = render(
    <UiPreferencesProvider>
      <MessageComponent message={message} prevMessage={null} createDiff={createCachedDiffCalculator()} provider="claude" />
    </UiPreferencesProvider>,
  );
  for (let pass = 0; pass < 10; pass += 1) {
    const closed = [...container.querySelectorAll<HTMLElement>('[aria-expanded="false"]')];
    if (closed.length === 0) break;
    closed.forEach((trigger) => fireEvent.click(trigger));
  }
  // React's generated ids count up across renders; only where they are used matters.
  const markup = container.innerHTML.replace(/:r[0-9a-z]+:/g, ':id:');
  unmount();
  return markup;
};

afterEach(cleanup);
// The highlighter and KaTeX are lazy chunks: a render before they arrive shows a code block's
// text plain, one after shows it highlighted. Comparing two renders' markup needs them loaded
// first, or the comparison depends on when the chunk lands between the two.
beforeAll(() => loadMarkdownChunks());

describe('a tool card drawn from what the server sends', () => {
  it('uses the server\'s own allow-list for the fixtures', () => {
    FIXTURES.forEach((fixture) => {
      expect(pickToolUseResult(fixture.toolName, fixture.toolUseResult), fixture.name).toEqual(fixture.expected ?? undefined);
    });
  });

  for (const fixture of FIXTURES) {
    it(`${fixture.name}: is the card drawn from the whole result`, () => {
      const sent = fixture.expected ?? undefined;
      for (const rows of [historyRows, liveRows]) {
        const whole = expandedMarkup(rows(fixture, fixture.toolUseResult));
        expect(whole.length).toBeGreaterThan(0);
        expect(expandedMarkup(rows(fixture, sent))).toBe(whole);
      }

      // The background-task id the strip and the stop buttons address the card by.
      const toolResult = { content: fixture.content, isError: false };
      expect(readBackgroundTaskId({ toolResult: { ...toolResult, toolUseResult: sent } }))
        .toBe(readBackgroundTaskId({ toolResult: { ...toolResult, toolUseResult: fixture.toolUseResult as ToolUseResultSummary } }));
    });
  }
});
