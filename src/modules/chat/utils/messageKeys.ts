import type { ChatMessage } from '@/shared/types';
import { itemMessages, visitItem } from '@/modules/chat/utils/transcriptTurns';
import type { TranscriptItem } from '@/modules/chat/utils/transcriptTurns';

const toMessageKeyPart = (value: unknown): string | null => {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }

  const normalized = String(value).trim();
  return normalized.length > 0 ? normalized : null;
};

const deriveIntrinsicMessageKey = (message: ChatMessage): string | null => {
  const candidates = [
    message.id,
    message.messageId,
    message.toolId,
    message.toolCallId,
    message.blobId,
    message.rowid,
    message.sequence,
  ];

  for (const candidate of candidates) {
    const keyPart = toMessageKeyPart(candidate);
    if (keyPart) {
      return `message-${message.type}-${keyPart}`;
    }
  }

  const timestamp = new Date(message.timestamp).getTime();
  if (!Number.isFinite(timestamp)) {
    return null;
  }

  const contentPreview = typeof message.content === 'string' ? message.content.slice(0, 48) : '';
  const toolName = typeof message.toolName === 'string' ? message.toolName : '';
  return `message-${message.type}-${timestamp}-${toolName}-${contentPreview}`;
};

// Chat messages are immutable projections of store records, so a message's key is
// built once; the pane keys every loaded row on every stream tick.
const intrinsicKeys = new WeakMap<ChatMessage, string | null>();

/** The key a message carries by itself: its first id-like field, or its time and preview. */
export const getIntrinsicMessageKey = (message: ChatMessage): string | null => {
  const cached = intrinsicKeys.get(message);
  if (cached !== undefined) return cached;
  const key = deriveIntrinsicMessageKey(message);
  intrinsicKeys.set(message, key);
  return key;
};

/**
 * React keys for the transcript's rows, in order. Each message takes its intrinsic
 * key, with the occurrence index appended on a repeat; every message counts, the ones
 * inside an activity too. An activity is keyed by its first message, a turn end by the
 * message it follows.
 *
 * A server refresh can replace records with equivalent new objects, so identity is
 * no key across pagination or hydration; keys derived from the ordered messages keep
 * DOM nodes and component state when older history is prepended.
 */
export function transcriptRowKeys(items: TranscriptItem[]): string[] {
  const occurrences = new Map<string, number>();
  const keys = new Map<ChatMessage, string>();
  const keyOf = (message: ChatMessage): string => {
    const intrinsicKey = getIntrinsicMessageKey(message) ?? 'message-generated';
    const seen = occurrences.get(intrinsicKey) ?? 0;
    occurrences.set(intrinsicKey, seen + 1);
    const key = seen === 0 ? intrinsicKey : `${intrinsicKey}__${seen}`;
    keys.set(message, key);
    return key;
  };
  return items.map((item) => {
    const [head] = itemMessages(item).map(keyOf);
    return visitItem(item, {
      message: () => head,
      activity: () => `activity-${head}`,
      'turn-end': (end) => `turn-end-${keys.get(end.after)}`,
    });
  });
}
