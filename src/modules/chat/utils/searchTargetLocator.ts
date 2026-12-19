import type { ChatMessage } from '@/shared/types';

/**
 * Locates the message a sidebar search result points at, against the loaded
 * transcript rather than the rendered DOM.
 *
 * The jump used to render the entire transcript and then scan `.chat-message`
 * textContent for the snippet, retrying fifteen times before giving up
 * silently. Resolving the index from the data first means the caller can size
 * the render window so the target is guaranteed to be on screen, and a miss is
 * knowable instead of being papered over by the nearest-timestamp fallback.
 */

/** Shorter fragments match too many messages to identify one. */
const MIN_SNIPPET_LENGTH = 10;

/** The sidebar sends an elided fragment; only the leading part is reliable. */
const MAX_SNIPPET_LENGTH = 80;

export type SearchTarget = {
  snippet?: string;
  timestamp?: string;
};

/** Every field of a message that ends up as rendered text. */
function getSearchableText(message: ChatMessage): string {
  const parts = [message.displayText, message.content];

  if (typeof message.toolInput === 'string') {
    parts.push(message.toolInput);
  }
  const toolResultContent = message.toolResult?.content;
  if (typeof toolResultContent === 'string') {
    parts.push(toolResultContent);
  }

  return parts.filter(Boolean).join('\n').toLowerCase();
}

function normalizeSearchSnippet(snippet: string): string {
  return snippet
    .replace(/^\.{3}/, '')
    .replace(/\.{3}$/, '')
    .trim()
    .slice(0, MAX_SNIPPET_LENGTH)
    .toLowerCase()
    .trim();
}

/**
 * Returns the index of the best match, or -1 when the target is not in the
 * loaded transcript. The snippet is authoritative; the timestamp only breaks a
 * tie when no snippet matched, mirroring what the previous DOM scan did.
 */
export function findSearchTargetIndex(
  messages: ChatMessage[],
  target: SearchTarget,
): number {
  const snippetIndex = findSnippetIndex(messages, target.snippet);
  return snippetIndex >= 0 ? snippetIndex : findNearestTimestampIndex(messages, target.timestamp);
}

/** The first message holding the snippet; -1 when none does or the snippet is too short to identify one. */
function findSnippetIndex(messages: ChatMessage[], snippet = ''): number {
  const phrase = normalizeSearchSnippet(snippet);
  if (phrase.length < MIN_SNIPPET_LENGTH) {
    return -1;
  }
  return messages.findIndex((message) => getSearchableText(message).includes(phrase));
}

/** The message stamped nearest to the timestamp (the first on a tie); -1 without a valid timestamp. */
function findNearestTimestampIndex(messages: ChatMessage[], timestamp = ''): number {
  const targetTime = new Date(timestamp).getTime();
  if (!timestamp || !Number.isFinite(targetTime)) {
    return -1;
  }
  // An unparseable message time gives a NaN distance, which is never the nearest.
  return messages.reduce(
    (nearest, message, index) => {
      const distance = Math.abs(new Date(message.timestamp).getTime() - targetTime);
      return distance < nearest.distance ? { index, distance } : nearest;
    },
    { index: -1, distance: Infinity },
  ).index;
}

/**
 * How many trailing messages must be rendered for `targetIndex` to be on screen.
 *
 * `visibleMessages` is a tail slice, so covering an old hit means rendering
 * everything after it. Exported for the caller and pinned by tests because an
 * off-by-one here scrolls to the wrong row or to nothing at all.
 */
export function resolveSearchWindowSize(
  messageCount: number,
  targetIndex: number,
  trailingContext: number,
): number {
  return messageCount - targetIndex + trailingContext;
}
