import assert from 'node:assert/strict';

import { describe, it } from 'vitest';

import type { ChatMessage } from '@/shared/types';
import { getIntrinsicMessageKey, transcriptRowKeys } from '@/modules/chat/utils/messageKeys';
import type { ActivityItem, MessageItem, TurnEndItem } from '@/modules/chat/utils/transcriptTurns';

const message = (fields: Partial<ChatMessage>): ChatMessage => ({
  type: 'assistant',
  timestamp: '2026-01-01T00:00:00.000Z',
  ...fields,
} as ChatMessage);

const item = (fields: Partial<ChatMessage>): MessageItem => {
  const row = message(fields);
  return { kind: 'message', message: row, prev: null, timestamp: row.timestamp };
};

// Only what the keys read: the rows an item draws, and the row a turn end follows.
const activity = (rows: ChatMessage[]): ActivityItem => ({ kind: 'activity', rows, timestamp: rows[0].timestamp } as ActivityItem);
const turnEnd = (after: ChatMessage): TurnEndItem => ({ kind: 'turn-end', rows: [after], after, timestamp: after.timestamp } as TurnEndItem);

describe('transcriptRowKeys', () => {
  it('keys a message by its id, an activity by its first message and a turn end by the one it follows', () => {
    const reply = item({ id: 'a1' });
    const items = [
      item({ type: 'user', id: 'u1' }),
      activity([message({ toolId: 't1' }), message({ toolId: 't2' })]),
      reply,
      turnEnd(reply.message),
    ];

    assert.deepEqual(transcriptRowKeys(items), [
      'message-user-u1',
      'activity-message-assistant-t1',
      'message-assistant-a1',
      'turn-end-message-assistant-a1',
    ]);
  });

  it('numbers repeats in order, counting the messages inside activities', () => {
    const last = item({ id: 'same' });
    const items = [
      item({ id: 'same' }),
      activity([message({ id: 'same' }), message({ id: 'same' })]),
      last,
      turnEnd(last.message),
    ];

    assert.deepEqual(transcriptRowKeys(items), [
      'message-assistant-same',
      'activity-message-assistant-same__1',
      'message-assistant-same__3',
      'turn-end-message-assistant-same__3',
    ]);
  });

  it('falls back to the time and a preview, then to a generated key', () => {
    const items = [
      item({ content: 'hello there', toolName: 'Bash' }),
      item({ timestamp: 'not a time' }),
      item({ timestamp: 'not a time either' }),
    ];

    assert.deepEqual(transcriptRowKeys(items), [
      `message-assistant-${Date.parse('2026-01-01T00:00:00.000Z')}-Bash-hello there`,
      'message-generated',
      'message-generated__1',
    ]);
  });

  it('builds a message key once and returns the same one after', () => {
    const row = message({ messageId: 'm1' });
    assert.equal(getIntrinsicMessageKey(row), 'message-assistant-m1');
    assert.equal(getIntrinsicMessageKey(row), 'message-assistant-m1');
  });
});
