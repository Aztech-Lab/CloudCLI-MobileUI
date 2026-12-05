/**
 * [local] The transcript's render window (docs/fork/TRANSCRIPT.md, "The render window"): which of
 * the loaded messages the pane renders. It starts at one message, named by its intrinsic key, and
 * runs to the end. Naming the start, rather than counting from either end, keeps it in place
 * through everything that changes the list around it: rows appended below, older pages or a whole
 * "Load all" prepended above, a refresh that replaces records with equal new objects.
 */
import type { ChatMessage } from '@/shared/types';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';

/** The key of the oldest rendered message; null renders from the first loaded one. */
export type WindowStart = string | null;

/**
 * Index of the first rendered message. A start that is no longer loaded (a rewind cut it away)
 * falls back to the last `fallbackCount` messages rather than to all of them.
 */
export function windowStartIndex(messages: ChatMessage[], start: WindowStart, fallbackCount: number): number {
  if (start === null) return 0;
  const index = messages.findIndex((message) => getIntrinsicMessageKey(message) === start);
  return index >= 0 ? index : Math.max(0, messages.length - fallbackCount);
}

/** The key of the message at `index`, or of the nearest later one that has a key. */
function keyFrom(messages: ChatMessage[], index: number): string | null {
  for (let i = Math.max(0, index); i < messages.length; i += 1) {
    const key = getIntrinsicMessageKey(messages[i]);
    if (key !== null) return key;
  }
  return null;
}

/** The window start that renders from `index` on; null (from the first message) at 0. */
export function windowStartAt(messages: ChatMessage[], index: number): WindowStart {
  return index <= 0 ? null : keyFrom(messages, index);
}

/**
 * The window start held at the message at `index`, even the first: rows that arrive above it
 * later (a "Load all", a search's full read) stay out of the window until revealed.
 */
export function pinnedWindowStart(messages: ChatMessage[], index: number): WindowStart {
  return keyFrom(messages, index);
}
