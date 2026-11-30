import assert from 'node:assert/strict';

import { describe, it } from 'vitest';

import type { ChatMessage, ToolGroupItem } from '@/shared/types';
import { getIntrinsicMessageKey, transcriptRowKeys } from '@/modules/chat/utils/messageKeys';

const message = (fields: Partial<ChatMessage>): ChatMessage => ({
  type: 'assistant',
  timestamp: '2026-01-01T00:00:00.000Z',
  ...fields,
} as ChatMessage);

const group = (messages: ChatMessage[]): ToolGroupItem => ({
  _isGroup: true,
  toolName: 'Bash',
  messages,
  timestamp: messages[0].timestamp,
} as ToolGroupItem);

describe('transcriptRowKeys', () => {
  it('keys a message by its id and a group by its first message', () => {
    const items = [
      message({ type: 'user', id: 'u1' }),
      group([message({ toolId: 't1' }), message({ toolId: 't2' })]),
      message({ id: 'a1' }),
    ];

    assert.deepEqual(transcriptRowKeys(items), [
      'message-user-u1',
      'tool-group-message-assistant-t1',
      'message-assistant-a1',
    ]);
  });

  it('numbers repeats in order, counting the messages inside groups', () => {
    const items = [
      message({ id: 'same' }),
      group([message({ id: 'same' }), message({ id: 'same' })]),
      message({ id: 'same' }),
    ];

    assert.deepEqual(transcriptRowKeys(items), [
      'message-assistant-same',
      'tool-group-message-assistant-same__1',
      'message-assistant-same__3',
    ]);
  });

  it('falls back to the time and a preview, then to a generated key', () => {
    const items = [
      message({ content: 'hello there', toolName: 'Bash' }),
      message({ timestamp: 'not a time' }),
      message({ timestamp: 'not a time either' }),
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
