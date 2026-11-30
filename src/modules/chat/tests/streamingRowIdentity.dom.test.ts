import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import { useSessionStore } from '@/modules/chat/hooks/useSessionStore';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';

/**
 * A streamed reply is one row republished every 100 ms. Its render key derives
 * from its timestamp, so the row must keep the timestamp of its first flush:
 * a fresh one per flush gave the reply a new key each time, and React remounted
 * the whole reply ten times a second — re-parsing and re-highlighting all of it
 * and dropping a selection the reader had started inside it.
 */

afterEach(() => { vi.useRealTimers(); });

const streamedRowKey = (store: ReturnType<typeof useSessionStore>) => {
  const [row] = normalizedToChatMessages(store.getMessages('s1'));
  return { key: getIntrinsicMessageKey(row), row };
};

test('a streamed reply keeps its render key across flushes and when it finishes', () => {
  vi.useFakeTimers({ now: Date.parse('2026-11-29T10:00:00.000Z') });
  const { result } = renderHook(() => useSessionStore());

  act(() => { result.current.updateStreaming('s1', 'The exporter now', 'cursor'); });
  const first = streamedRowKey(result.current);

  vi.setSystemTime(Date.parse('2026-11-29T10:00:01.500Z'));
  act(() => { result.current.updateStreaming('s1', 'The exporter now streams every row as it is read from the table.', 'cursor'); });
  const later = streamedRowKey(result.current);

  act(() => { result.current.finalizeStreaming('s1'); });
  const finished = streamedRowKey(result.current);

  assert.equal(first.row.timestamp, '2026-11-29T10:00:00.000Z');
  assert.equal(later.row.timestamp, first.row.timestamp);
  assert.equal(later.row.isStreaming, true);
  assert.equal(finished.row.isStreaming, undefined);
  // The key carries a content prefix, so it settles once the text is past it;
  // what must not change is the timestamp half.
  assert.equal(later.key, finished.key);
  assert.ok(first.key?.startsWith(`message-assistant-${Date.parse('2026-11-29T10:00:00.000Z')}-`));
});

test('a new reply after a finished one starts with its own timestamp', () => {
  vi.useFakeTimers({ now: Date.parse('2026-11-29T10:00:00.000Z') });
  const { result } = renderHook(() => useSessionStore());

  act(() => { result.current.updateStreaming('s1', 'First reply.', 'cursor'); });
  act(() => { result.current.finalizeStreaming('s1'); });
  vi.setSystemTime(Date.parse('2026-11-29T10:05:00.000Z'));
  act(() => { result.current.updateStreaming('s1', 'Second reply.', 'cursor'); });

  const rows = result.current.getMessages('s1');
  assert.deepEqual(rows.map((row) => row.timestamp), ['2026-11-29T10:00:00.000Z', '2026-11-29T10:05:00.000Z']);
});
