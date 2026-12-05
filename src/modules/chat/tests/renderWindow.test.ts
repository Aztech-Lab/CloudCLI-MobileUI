import { describe, expect, it } from 'vitest';

import type { ChatMessage } from '@/shared/types';
import { pinnedWindowStart, windowStartAt, windowStartIndex } from '@/modules/chat/utils/renderWindow';

const msg = (id: string | null, n: number): ChatMessage => ({
  ...(id === null ? {} : { id }),
  type: 'assistant',
  content: id === null ? '' : `row ${id}`,
  timestamp: id === null ? 'not a time' : new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
} as ChatMessage);
const list = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => msg(`m${from + i}`, from + i));

describe('the render window', () => {
  it('starts at the named message, wherever it moved to', () => {
    const start = windowStartAt(list(0, 40), 20);
    expect(windowStartIndex(list(0, 40), start, 20)).toBe(20);
    // Older history prepended above and rows appended below: the same message still starts it.
    expect(windowStartIndex(list(-500, 60), start, 20)).toBe(520);
  });

  it('renders from the first message at 0, and holds even the first one when pinned', () => {
    expect(windowStartAt(list(0, 40), 0)).toBeNull();
    expect(windowStartIndex(list(-10, 40), null, 20)).toBe(0);
    const pinned = pinnedWindowStart(list(0, 40), 0);
    expect(windowStartIndex(list(-10, 40), pinned, 20)).toBe(10);
  });

  it('falls back to the newest messages when its start is gone, not to all of them', () => {
    expect(windowStartIndex(list(0, 100), 'message-assistant-gone', 20)).toBe(80);
  });

  it('starts at the nearest later message that has a key', () => {
    const messages = [msg('m0', 0), msg(null, 1), msg('m2', 2)];
    expect(windowStartIndex(messages, windowStartAt(messages, 1), 20)).toBe(2);
  });
});
