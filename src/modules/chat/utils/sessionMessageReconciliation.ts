import type { NormalizedMessage } from '@/shared/types';
import { readMessageTime } from '@/modules/chat/utils/messageTime';

const LOCAL_USER_DEDUPE_WINDOW_MS = 5 * 60 * 1000;
const LOCAL_USER_DEDUPE_CLOCK_SKEW_MS = 10_000;
const LOCAL_ATTACHMENT_ONLY_DEDUPE_WINDOW_MS = 30_000;

type UserTurnFingerprint = {
  text: string;
  imageCount: number;
  fileCount: number;
};

function userTurnFingerprint(message: NormalizedMessage): UserTurnFingerprint | null {
  if (message.kind !== 'text' || message.role !== 'user') return null;

  const text = (message.content || '').trim();
  const imageCount = Array.isArray(message.images) ? message.images.length : 0;
  const fileCount = Array.isArray(message.files) ? message.files.length : 0;
  if (!text && imageCount === 0 && fileCount === 0) return null;

  return { text, imageCount, fileCount };
}

function userTurnFingerprintsMatch(
  local: UserTurnFingerprint,
  server: UserTurnFingerprint,
): boolean {
  return (
    local.text === server.text
    && local.imageCount === server.imageCount
    && local.fileCount === server.fileCount
  );
}

function findServerEchoForLocalUser(
  localMessage: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  claimedServerIds: Set<string>,
): NormalizedMessage | null {
  const localFingerprint = userTurnFingerprint(localMessage);
  const localTime = readMessageTime(localMessage);
  if (!localFingerprint || localTime === null) {
    return null;
  }

  // The echo of an edited message may only be retired by a row that was not
  // in the transcript when the cut was made. Text and a time window are not
  // enough for it: a rewind that branches re-stamps every surviving turn to
  // the moment of the copy, so an earlier turn with the same words — "yes",
  // "continue", the typo being corrected — lands inside the window and would
  // retire the message the user just sent.
  const firstEligibleIndex = localMessage.replacesAfterRowCount ?? 0;

  const dedupeWindow = localFingerprint.text
    ? LOCAL_USER_DEDUPE_WINDOW_MS
    : LOCAL_ATTACHMENT_ONLY_DEDUPE_WINDOW_MS;
  let closestMatch: NormalizedMessage | null = null;
  let closestTimeDifference = Number.POSITIVE_INFINITY;

  for (let index = firstEligibleIndex; index < serverMessages.length; index++) {
    const serverMessage = serverMessages[index];
    if (claimedServerIds.has(serverMessage.id)) {
      continue;
    }

    const serverFingerprint = userTurnFingerprint(serverMessage);
    if (!serverFingerprint || !userTurnFingerprintsMatch(localFingerprint, serverFingerprint)) {
      continue;
    }

    const serverTime = readMessageTime(serverMessage);
    if (
      serverTime === null
      || serverTime < localTime - LOCAL_USER_DEDUPE_CLOCK_SKEW_MS
      || serverTime - localTime > dedupeWindow
    ) {
      continue;
    }

    const timeDifference = Math.abs(serverTime - localTime);
    if (timeDifference < closestTimeDifference) {
      closestMatch = serverMessage;
      closestTimeDifference = timeDifference;
    }
  }

  return closestMatch;
}

/**
 * Removes local optimistic user rows once a corresponding persisted turn is
 * available. Matches are one-to-one so repeated sends cannot claim one row.
 */
export function removeOptimisticUserEchoes(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] {
  const claimedServerIds = new Set<string>();

  return realtimeMessages.filter((message) => {
    if (!message.id.startsWith('local_')) {
      return true;
    }

    const serverEcho = findServerEchoForLocalUser(message, serverMessages, claimedServerIds);
    if (!serverEcho) {
      return true;
    }

    claimedServerIds.add(serverEcho.id);
    return false;
  });
}

/**
 * [local] How far apart a live command card and the persisted card of the
 * same command may be stamped. The persisted card is written when the model
 * makes the call, the live one when the command starts (or is first listed),
 * seconds apart; an earlier run of the same command is minutes away.
 */
const LIVE_COMMAND_MATCH_WINDOW_MS = 2 * 60 * 1000;

function readToolInputRecord(input: unknown): Record<string, unknown> | null {
  if (input && typeof input === 'object') {
    return input as Record<string, unknown>;
  }
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input) as unknown;
      return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * [local] The key a persisted card is matched to a live card by, in the form
 * the server gives live cards (`dedupeKey`): `agent:<agent thread id>` for a
 * subagent's card, `bash:<command>` for a command. Null for anything else.
 */
export function historyCardDedupeKey(message: NormalizedMessage): string | null {
  if (message.kind !== 'tool_use' || message.parentToolUseId) {
    return null;
  }
  const agentId = message.subagent && typeof message.subagent.id === 'string' ? message.subagent.id : '';
  if (agentId) {
    return `agent:${agentId}`;
  }
  if (message.toolName === 'Bash') {
    const command = readToolInputRecord(message.toolInput)?.command;
    const text = typeof command === 'string' ? command.trim() : '';
    return text ? `bash:${text}` : null;
  }
  return null;
}

/**
 * [local] Live cards the persisted transcript already holds under another id.
 *
 * Codex on the app-server runtime names a live tool card by the protocol's
 * item id, and its rollout may name the same call differently. Such a live
 * card carries a `dedupeKey`; once the history has a card with that key, the
 * live card is dropped and every live row that pointed at it (its result, its
 * task status, its subagent's activity) points at the history card instead,
 * so a reload or a history refresh shows one card. Rows without a
 * `dedupeKey` (every other provider, and Codex exec) are returned unchanged.
 *
 * Matching is one to one. An agent's card matches by its agent thread; a
 * command's matches the nearest persisted card of the same command stamped
 * within LIVE_COMMAND_MATCH_WINDOW_MS, so an earlier run of the same command
 * is never taken for it.
 */
export function reconcileLiveCardsWithHistory(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] {
  if (!realtimeMessages.some((message) => message.dedupeKey)) {
    return realtimeMessages;
  }

  const history = indexHistoryCards(serverMessages);
  const alias = matchLiveCardsToHistory(realtimeMessages, history);
  if (alias.size === 0) {
    return realtimeMessages;
  }

  const aliasOf = (id: string | undefined) => (id ? alias.get(id) : undefined);
  return realtimeMessages
    .filter((message) => !isMergedIntoHistory(message, aliasOf, history.resultIds))
    .map((message) => redirectToHistoryCards(message, aliasOf));
}

type ToolCard = NormalizedMessage & { kind: 'tool_use'; toolId: string };

type HistoryCardIndex = {
  toolIds: Set<string>;
  resultIds: Set<string>;
  cardsByKey: Map<string, ToolCard[]>;
};

const isToolCard = (message: NormalizedMessage): message is ToolCard =>
  message.kind === 'tool_use' && Boolean(message.toolId);

function indexHistoryCards(serverMessages: NormalizedMessage[]): HistoryCardIndex {
  const cards = serverMessages.filter(isToolCard);
  const cardsByKey = new Map<string, ToolCard[]>();
  for (const card of cards) {
    const key = historyCardDedupeKey(card);
    if (key) cardsByKey.set(key, [...(cardsByKey.get(key) ?? []), card]);
  }
  return {
    toolIds: new Set(cards.map((card) => card.toolId)),
    resultIds: new Set(serverMessages
      .filter((message) => message.kind === 'tool_result' && message.toolId)
      .map((message) => message.toolId as string)),
    cardsByKey,
  };
}

/** A live card missing from the history by id, with the key its rows carry. */
type KeyedLiveCard = { firstRow: ToolCard; dedupeKey: string };

function keyedLiveCards(realtimeMessages: NormalizedMessage[], history: HistoryCardIndex): KeyedLiveCard[] {
  const firstRows = new Map<string, ToolCard>();
  realtimeMessages.filter(isToolCard).forEach((row) => {
    if (!firstRows.has(row.toolId)) firstRows.set(row.toolId, row);
  });
  // The key comes from the first row of a card that carries one (a card can be
  // sent before it knows its agent's thread).
  const keyOf = (toolId: string) => realtimeMessages
    .find((row) => row.kind === 'tool_use' && row.toolId === toolId && row.dedupeKey)?.dedupeKey;
  return [...firstRows.values()]
    .filter((firstRow) => !history.toolIds.has(firstRow.toolId))
    .flatMap((firstRow) => {
      const dedupeKey = keyOf(firstRow.toolId);
      return dedupeKey ? [{ firstRow, dedupeKey }] : [];
    });
}

/** The persisted command card stamped nearest to the live one, within the match window. */
function nearestCommandCard(live: NormalizedMessage, candidates: ToolCard[]): ToolCard | undefined {
  const liveTime = readMessageTime(live);
  if (liveTime === null) return undefined;
  const distanceTo = (card: ToolCard) => {
    const cardTime = readMessageTime(card);
    return cardTime === null ? Number.NaN : Math.abs(cardTime - liveTime);
  };
  return candidates
    .map((card) => ({ card, distance: distanceTo(card) }))
    .filter(({ distance }) => distance <= LIVE_COMMAND_MATCH_WINDOW_MS)
    .reduce<{ card: ToolCard; distance: number } | undefined>(
      (nearest, entry) => (nearest && nearest.distance <= entry.distance ? nearest : entry),
      undefined,
    )?.card;
}

function pickHistoryCard({ firstRow, dedupeKey }: KeyedLiveCard, candidates: ToolCard[]): ToolCard | undefined {
  return dedupeKey.startsWith('agent:') ? candidates[0] : nearestCommandCard(firstRow, candidates);
}

/** Live card id -> history card id, matched one to one in the order the live cards appear. */
function matchLiveCardsToHistory(realtimeMessages: NormalizedMessage[], history: HistoryCardIndex): Map<string, string> {
  // A history card that a live card already matches by id is that card's.
  const claimed = new Set(realtimeMessages
    .filter(isToolCard)
    .map((card) => card.toolId)
    .filter((toolId) => history.toolIds.has(toolId)));

  const alias = new Map<string, string>();
  for (const liveCard of keyedLiveCards(realtimeMessages, history)) {
    const candidates = (history.cardsByKey.get(liveCard.dedupeKey) ?? []).filter((card) => !claimed.has(card.toolId));
    const match = pickHistoryCard(liveCard, candidates);
    if (!match) continue;
    claimed.add(match.toolId);
    alias.set(liveCard.firstRow.toolId, match.toolId);
  }
  return alias;
}

/** A live card that became a history card, or its result when the history already holds one. */
function isMergedIntoHistory(
  message: NormalizedMessage,
  aliasOf: (id: string | undefined) => string | undefined,
  historyResultIds: Set<string>,
): boolean {
  const target = aliasOf(message.toolId);
  if (target === undefined) return false;
  return message.kind === 'tool_use' || (message.kind === 'tool_result' && historyResultIds.has(target));
}

const REDIRECTED_FIELDS = ['toolUseId', 'parentToolUseId'] as const;
const RESULT_REDIRECTED_FIELDS = ['toolId', ...REDIRECTED_FIELDS] as const;

/** Points a live row's references to merged live cards at their history cards; unchanged rows keep identity. */
function redirectToHistoryCards(
  message: NormalizedMessage,
  aliasOf: (id: string | undefined) => string | undefined,
): NormalizedMessage {
  const fields = message.kind === 'tool_result' ? RESULT_REDIRECTED_FIELDS : REDIRECTED_FIELDS;
  const patch = fields
    .map((field) => [field, aliasOf(message[field])] as const)
    .filter(([, target]) => target !== undefined);
  return patch.length === 0 ? message : { ...message, ...Object.fromEntries(patch) };
}
