/**
 * Session-keyed message store.
 *
 * Holds per-session state in a Map keyed by sessionId.
 * Session switch = change activeSessionId pointer. No clearing. Old data stays.
 * WebSocket handler = store.appendRealtime(msg.sessionId, msg). One line.
 * No localStorage for messages. Backend JSONL is the source of truth.
 */

import { useCallback, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { LLMProvider, NormalizedMessage } from '@/shared/types';
import { sideQuestionStore } from '@/modules/chat/hooks/useSideQuestions';
import {
  reconcileLiveCardsWithHistory,
  removeOptimisticUserEchoes,
} from '@/modules/chat/utils/sessionMessageReconciliation';
import { readChecklistTodos } from '@shared/checklist';
import type { ChecklistEntry } from '@shared/checklist';
import {
  applyBackgroundLaunchStates,
  readBackgroundLaunchStates,
  type BackgroundLaunchStates,
} from '@/modules/chat/utils/backgroundLaunchStates';
import { takeLaunchHistoryPage } from '@/modules/chat/utils/launchHistoryPage';
import { readMessageTime } from '@/modules/chat/utils/messageTime';
import {
  hasReachedCachedTailTimeBoundary,
  latestPageIsCachedTail,
  mergeLatestServerPage,
  mergeOlderServerPage,
  planLatestPageBridge,
  resolveLatestPagePagination,
  SESSION_MESSAGES_PAGE_SIZE,
} from '@/modules/chat/utils/sessionMessagePagination';
import type { SessionMessagesRequestOptions } from '@/modules/chat/utils/sessionMessagePagination';

// ─── NormalizedMessage (mirrors server/adapters/types.js) ────────────────────


// ─── Per-session slot ────────────────────────────────────────────────────────

export type SessionStatus = 'idle' | 'loading' | 'streaming' | 'error';

export type SessionSlot = {
  serverMessages: NormalizedMessage[];
  realtimeMessages: NormalizedMessage[];
  merged: NormalizedMessage[];
  /** @internal Cache-invalidation refs for computeMerged */
  _lastServerRef: NormalizedMessage[];
  _lastRealtimeRef: NormalizedMessage[];
  /**
   * @internal Serializes history reads for this session so an older-page
   * request calculates its offset after any latest-page refresh completes.
   */
  _historyMutationQueue: Promise<void>;
  /**
   * @internal [local] The next older page, requested while the reader scrolls toward the top
   * (`prefetchOlder`) and taken by the `fetchMore` that asks for the same offset.
   */
  _olderPrefetch: OlderPagePrefetch | null;
  /**
   * [local] The newest checklist snapshot in the whole transcript, as the latest page reported it
   * (docs/fork/TASK_CHECKLIST.md): on a long run its row is often older than the loaded pages.
   */
  checklist: ChecklistSnapshot | null;
  status: SessionStatus;
  /** [local] When the server rows were requested: the transcript is as of then (0: never read). */
  fetchedAt: number;
  total: number;
  hasMore: boolean;
  offset: number;
  tokenUsage: unknown;
};

const EMPTY: NormalizedMessage[] = [];
const SESSION_HISTORY_REQUEST_TIMEOUT_MS = 30_000;

function createEmptySlot(): SessionSlot {
  return {
    serverMessages: EMPTY,
    realtimeMessages: EMPTY,
    merged: EMPTY,
    _lastServerRef: EMPTY,
    _lastRealtimeRef: EMPTY,
    _olderPrefetch: null,
    checklist: null,
    status: 'idle',
    fetchedAt: 0,
    total: 0,
    hasMore: false,
    offset: 0,
    // `undefined` means "no page has reported usage for this session yet", and
    // every consumer distinguishes that from a reported `null`. Initialising it
    // to `null` made the two indistinguishable, so a provider whose history
    // payload carries no usage looked like one reporting zero — and every
    // history refresh overwrote the value fetched from the token-usage
    // endpoint with it.
    tokenUsage: undefined,
    _historyMutationQueue: Promise.resolve(),
  };
}

type SessionHistoryPage = {
  messages: NormalizedMessage[];
  total: number;
  hasMore: boolean;
  tokenUsage?: unknown;
  /** When the request went out: the page shows the session as of then. */
  requestedAt: number;
  checklist: ChecklistSnapshot | null;
  /** [local] Every background launch of the session as it stands now (see utils/backgroundLaunchStates). */
  backgroundLaunches: BackgroundLaunchStates | null;
};

export type ChecklistSnapshot = { rowId: string; todos: ChecklistEntry[] };

/** The server's checklist snapshot, checked: it is the provider's data, relayed. */
const readChecklistSnapshot = (value: unknown): ChecklistSnapshot | null => {
  if (!value || typeof value !== 'object') return null;
  const { rowId, todos } = value as { rowId?: unknown; todos?: unknown };
  return typeof rowId === 'string' ? { rowId, todos: readChecklistTodos({ todos }) } : null;
};

type OlderPagePrefetch = {
  offset: number;
  limit: number;
  /** Null when the request failed: `fetchMore` then asks again. */
  page: Promise<SessionHistoryPage | null>;
  /** The page has arrived (successfully): taking it now costs no wait. */
  ready: boolean;
};

function enqueueHistoryMutation<T>(
  slot: SessionSlot,
  operation: () => Promise<T>,
): Promise<T> {
  const result = slot._historyMutationQueue.then(operation);
  slot._historyMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function requestSessionHistoryPage(
  sessionId: string,
  options: SessionMessagesRequestOptions,
): Promise<SessionHistoryPage> {
  // [local] The launch may already have asked for this page (utils/launchHistoryPage.ts).
  const launchPage = await takeLaunchHistoryPage(sessionId, options);
  const requestedAt = launchPage?.requestedAt ?? Date.now();
  const response = launchPage?.response ?? await api.providers.sessionMessages(sessionId, options, {
    signal: AbortSignal.timeout(SESSION_HISTORY_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const body = await response.json();
  const data = body?.data ?? body;
  const messages: NormalizedMessage[] = Array.isArray(data.messages) ? data.messages : [];

  // The server sends the session's whole side-question list on every page
  // (not just the page's own rows), so the store is replaced here rather
  // than merged, regardless of which page this request fetched.
  if (Array.isArray(data.sideQuestions)) {
    sideQuestionStore.replaceForSession(sessionId, data.sideQuestions);
  }

  return {
    messages,
    total: typeof data.total === 'number' ? data.total : messages.length,
    hasMore: Boolean(data.hasMore),
    requestedAt,
    checklist: readChecklistSnapshot(data.checklist),
    backgroundLaunches: readBackgroundLaunchStates(data.backgroundLaunches),
    ...(
      data && typeof data === 'object' && 'tokenUsage' in data
        ? { tokenUsage: data.tokenUsage }
        : {}
    ),
  };
}

/** The slot's older-page prefetch when it is for `request`; the prefetch is used once either way. */
async function takeOlderPrefetch(
  slot: SessionSlot,
  request: { limit: number; offset: number },
): Promise<SessionHistoryPage | null> {
  const prefetch = slot._olderPrefetch;
  slot._olderPrefetch = null;
  if (!prefetch || prefetch.offset !== request.offset || prefetch.limit !== request.limit) return null;
  return prefetch.page;
}

function compareMessagesChronologically(a: NormalizedMessage, b: NormalizedMessage): number {
  const timeA = readMessageTime(a) ?? 0;
  const timeB = readMessageTime(b) ?? 0;
  if (timeA !== timeB) {
    return timeA - timeB;
  }
  return 0;
}

/**
 * The time a row sorts by, which is its own except for one case.
 *
 * The optimistic echo of an edited message is the row whose clock cannot be
 * trusted against the rows around it. Providers that rewind by branching —
 * Codex has no way to resume a transcript partway, so an edit copies the kept
 * history into a new one — write the copy with the timestamps of the copy. So
 * every turn that survived the cut comes back from the next refresh stamped a
 * moment *after* the replacement was typed, and the message the user just sent
 * jumps to the top of the conversation.
 *
 * A replacement is by definition the newest thing in the conversation, so it
 * is sorted as such instead of by what the clock said when it was typed.
 */
function readSortTime(message: NormalizedMessage, replacementFloor: number): number {
  const time = readMessageTime(message) ?? 0;
  return message.replacesAnchorId ? Math.max(time, replacementFloor) : time;
}

/**
 * Count how many user turns precede `message` in `chronological`, the server
 * and realtime rows merged by time. Used to match a realtime row to the correct
 * turn on disk when several turns share identical assistant text.
 */
function getUserTurnOrdinalBefore(
  message: NormalizedMessage,
  chronological: NormalizedMessage[],
): number {
  const messageTime = readMessageTime(message);
  let userCount = 0;

  for (const candidate of chronological) {
    if (candidate.id === message.id) {
      break;
    }

    const candidateTime = readMessageTime(candidate);
    if (
      messageTime !== null
      && candidateTime !== null
      && candidateTime > messageTime
    ) {
      break;
    }

    if (candidate.kind === 'text' && candidate.role === 'user') {
      userCount++;
    }
  }

  return Math.max(0, userCount - 1);
}

function findServerTurnRangeByOrdinal(
  serverMessages: NormalizedMessage[],
  turnOrdinal: number,
): { start: number; end: number } | null {
  let userCount = -1;
  let start = -1;

  for (let index = 0; index < serverMessages.length; index++) {
    const message = serverMessages[index];
    if (message.kind === 'text' && message.role === 'user') {
      userCount++;
      if (userCount === turnOrdinal) {
        start = index;
        break;
      }
    }
  }

  if (start < 0) {
    return null;
  }

  let end = serverMessages.length;
  for (let index = start + 1; index < serverMessages.length; index++) {
    if (serverMessages[index].kind === 'text' && serverMessages[index].role === 'user') {
      end = index;
      break;
    }
  }

  return { start, end };
}

function isAssistantTextEchoedInSameTurnOnServer(
  message: NormalizedMessage,
  serverMessages: NormalizedMessage[],
  chronological: () => NormalizedMessage[],
): boolean {
  const assistantText = (message.content || '').trim();
  if (!assistantText) {
    return false;
  }

  const turnOrdinal = getUserTurnOrdinalBefore(message, chronological());
  const turnRange = findServerTurnRangeByOrdinal(serverMessages, turnOrdinal);
  if (!turnRange) {
    return false;
  }

  return serverMessages
    .slice(turnRange.start + 1, turnRange.end)
    .some((serverMessage) =>
      serverMessage.kind === 'text'
      && serverMessage.role === 'assistant'
      && (serverMessage.content || '').trim() === assistantText,
    );
}

/**
 * After `finalizeStreaming`, the client holds a synthetic assistant `text` row
 * while the sessions API soon returns the same reply with a different id.
 * Those sit back-to-back in merged order and look like duplicate bubbles until
 * A persisted-tail refresh reconciles realtime. Collapse same-text assistant rows and
 * stream_placeholder → text when content matches.
 */
function dedupeAdjacentAssistantEchoes(merged: NormalizedMessage[]): NormalizedMessage[] {
  const out: NormalizedMessage[] = [];
  for (const m of merged) {
    APPLY_ECHO_ACTION[echoActionAfter(out[out.length - 1], m)](out, m);
  }
  return out;
}

type EchoAction = 'append' | 'replacePrevious' | 'drop';

const isAssistantText = (message: NormalizedMessage) => message.kind === 'text' && message.role === 'assistant';
const trimmedContent = (message: NormalizedMessage) => (message.content || '').trim();

/** A same-text assistant row replaces the stream row before it and is dropped after a same-text assistant row. */
function echoActionAfter(prev: NormalizedMessage | undefined, m: NormalizedMessage): EchoAction {
  const text = trimmedContent(m);
  const echoesPrev = prev !== undefined && isAssistantText(m) && text.length > 0 && trimmedContent(prev) === text;
  if (!echoesPrev) return 'append';
  if (prev.kind === 'stream_delta') return 'replacePrevious';
  return isAssistantText(prev) ? 'drop' : 'append';
}

const APPLY_ECHO_ACTION: Record<EchoAction, (out: NormalizedMessage[], m: NormalizedMessage) => void> = {
  append: (out, m) => { out.push(m); },
  replacePrevious: (out, m) => { out[out.length - 1] = m; },
  drop: () => {},
};

/**
 * After a server refresh, drop only the realtime rows the persisted transcript
 * already owns. Anything not yet on disk (common right after `complete`, while
 * JSONL indexing lags) stays in `realtimeMessages` so the chat pane never
 * flashes the empty "Continue your conversation" state.
 */
function pruneRealtimeSupersededByServer(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
): NormalizedMessage[] {
  if (realtimeMessages.length === 0) {
    return realtimeMessages;
  }

  const serverIds = new Set(serverMessages.map((message) => message.id));
  // One chronological view for every row checked below, sorted on first use.
  let chronologicalView: NormalizedMessage[] | null = null;
  const chronological = () =>
    (chronologicalView ??= [...serverMessages, ...realtimeMessages].sort(compareMessagesChronologically));
  // [local] A live card the history holds under another id is that card (Codex).
  const reconciledRealtimeMessages = removeOptimisticUserEchoes(
    serverMessages,
    reconcileLiveCardsWithHistory(serverMessages, realtimeMessages),
  );

  return reconciledRealtimeMessages.filter((message) => {
    if (serverIds.has(message.id)) {
      return false;
    }

    if (message.kind === 'stream_delta' || message.id === `__streaming_${message.sessionId}`) {
      if (isAssistantTextEchoedInSameTurnOnServer(message, serverMessages, chronological)) {
        return false;
      }
      return true;
    }

    if (message.kind === 'text' && message.role === 'assistant') {
      if (isAssistantTextEchoedInSameTurnOnServer(message, serverMessages, chronological)) {
        return false;
      }
      return true;
    }

    if (message.kind === 'text' && message.role === 'user') {
      return true;
    }

    if (message.kind === 'tool_use' && message.toolId) {
      if (serverMessages.some((serverMessage) => serverMessage.kind === 'tool_use' && serverMessage.toolId === message.toolId)) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Compute merged messages: server + realtime, deduped by id and adjacent
 * assistant echo (same trimmed text), so finalized stream rows do not stack
 * on top of the persisted copy before realtime is cleared.
 */
function computeMerged(server: NormalizedMessage[], realtime: NormalizedMessage[]): NormalizedMessage[] {
  if (realtime.length === 0) {
    return dedupeAdjacentAssistantEchoes(server);
  }
  if (server.length === 0) {
    return dedupeAdjacentAssistantEchoes(realtime);
  }

  const serverIds = new Set(server.map((message) => message.id));
  // [local] A live card the history holds under another id is that card (Codex).
  const reconciledRealtime = removeOptimisticUserEchoes(server, reconcileLiveCardsWithHistory(server, realtime));
  const extra = reconciledRealtime.filter((message) => {
    if (serverIds.has(message.id)) {
      return false;
    }
    return true;
  });

  if (extra.length === 0) {
    return dedupeAdjacentAssistantEchoes(server);
  }

  // Interleave by timestamp so live rows stay with their turn instead of
  // piling up at the bottom after every refresh. Sorting is stable and the
  // live rows come second, so a replacement that ties with the newest server
  // row still lands after it.
  const newestServerTime = server.reduce(
    (newest, message) => Math.max(newest, readMessageTime(message) ?? 0),
    0,
  );
  return dedupeAdjacentAssistantEchoes(
    [...server, ...extra].sort(
      (a, b) => readSortTime(a, newestServerTime) - readSortTime(b, newestServerTime),
    ),
  );
}

/**
 * Recompute slot.merged only when the input arrays have actually changed
 * (by reference). Returns true if merged was recomputed.
 */
function recomputeMergedIfNeeded(slot: SessionSlot): boolean {
  if (slot.serverMessages === slot._lastServerRef && slot.realtimeMessages === slot._lastRealtimeRef) {
    return false;
  }
  slot._lastServerRef = slot.serverMessages;
  slot._lastRealtimeRef = slot.realtimeMessages;
  slot.merged = computeMerged(slot.serverMessages, slot.realtimeMessages);
  return true;
}

type LatestHistoryRefreshResult = {
  applied: boolean;
  changed: boolean;
  deferred: boolean;
};

type CanRequestHistory = () => boolean;

// Token usage is JSON response data, so compare its serialized value instead
// of treating each freshly parsed response object as a state change.
function hasEquivalentTokenUsage(left: unknown, right: unknown): boolean {
  return Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right);
}

function olderPagePrecedesCachedHistory(
  olderMessages: NormalizedMessage[],
  cachedMessages: NormalizedMessage[],
): boolean {
  const olderNewest = olderMessages[olderMessages.length - 1];
  const cachedOldest = cachedMessages[0];
  if (!olderNewest || !cachedOldest) return true;

  const olderTime = readMessageTime(olderNewest);
  const cachedTime = readMessageTime(cachedOldest);
  return olderTime === null || cachedTime === null || olderTime <= cachedTime;
}

/**
 * [local] Brings the slot's launch rows, cached and live, up to a page's word on their tasks.
 * True when any row changed; the caller recomputes the merged view.
 */
function adoptBackgroundLaunchStates(slot: SessionSlot, page: SessionHistoryPage): boolean {
  const serverMessages = applyBackgroundLaunchStates(slot.serverMessages, page.backgroundLaunches);
  const realtimeMessages = applyBackgroundLaunchStates(slot.realtimeMessages, page.backgroundLaunches);
  const changed = serverMessages !== slot.serverMessages || realtimeMessages !== slot.realtimeMessages;
  slot.serverMessages = serverMessages;
  slot.realtimeMessages = realtimeMessages;
  return changed;
}

/**
 * Fetches and atomically applies a bounded persisted-tail reconciliation.
 * Every request is finite. Claude/Codex bridge discovery may use more than one
 * bounded chunk because their response `total` omits paginated tool results.
 */
async function refreshLatestSlotFromServer(
  sessionId: string,
  slot: SessionSlot,
  limit: number,
  canRequest: CanRequestHistory = () => true,
): Promise<LatestHistoryRefreshResult> {
  if (!canRequest()) {
    return { applied: false, changed: false, deferred: true };
  }

  const previousServerMessages = slot.serverMessages;
  const previousTotal = slot.total;
  const previousHasMore = slot.hasMore;
  const latestPage = await requestSessionHistoryPage(sessionId, {
    limit,
    offset: 0,
  });

  // [local] Nothing new since the slot was read (the launch's second read, a revisit): the slot
  // keeps its rows and the older page read ahead for them, which a new tail would have shifted
  // and so had to drop, and nothing re-renders. Only the read time moves.
  if (latestPageIsCachedTail(previousServerMessages, previousTotal, latestPage)) {
    const tokenUsageChanged = latestPage.tokenUsage !== undefined
      && !hasEquivalentTokenUsage(latestPage.tokenUsage, slot.tokenUsage);
    if (tokenUsageChanged) slot.tokenUsage = latestPage.tokenUsage;
    slot.fetchedAt = latestPage.requestedAt;
    // A task can settle without adding a row (its notification folds onto the launch).
    const launchesChanged = adoptBackgroundLaunchStates(slot, latestPage);
    if (launchesChanged) recomputeMergedIfNeeded(slot);
    return { applied: true, changed: tokenUsageChanged || launchesChanged, deferred: false };
  }

  let nextServerMessages: NormalizedMessage[] | null = null;
  let nextHasMore = previousHasMore;

  // A page with no older rows is the complete authoritative transcript. This
  // also removes cached rows after a provider-side truncation.
  if (!latestPage.hasMore) {
    nextServerMessages = latestPage.messages;
    nextHasMore = false;
  } else if (previousServerMessages.length === 0) {
    nextServerMessages = latestPage.messages;
    nextHasMore = true;
  } else {
    let fetchedWindow = latestPage.messages;
    let oldestFetchedPage = latestPage;
    let bridgeRowsFetched = 0;
    let reachedStartOfHistory = false;
    let mergedPage = mergeLatestServerPage(previousServerMessages, fetchedWindow);

    while (
      mergedPage.overlapLength === 0
      && !hasReachedCachedTailTimeBoundary(previousServerMessages, fetchedWindow)
    ) {
      const bridgeRequest = planLatestPageBridge(
        previousServerMessages,
        latestPage.messages,
        previousTotal,
        latestPage.total,
        bridgeRowsFetched,
      );
      if (!bridgeRequest) break;
      if (!canRequest()) {
        return { applied: false, changed: false, deferred: true };
      }

      const bridgePage = await requestSessionHistoryPage(sessionId, bridgeRequest);
      if (bridgePage.total !== latestPage.total) {
        console.warn(`[SessionStore] History changed while bridging ${sessionId}; retaining cached suffix.`);
        return { applied: false, changed: false, deferred: false };
      }
      if (bridgePage.messages.length === 0) break;

      const bridgeMerge = mergeOlderServerPage(fetchedWindow, bridgePage.messages);
      if (
        bridgeMerge.overlapLength > 0
        || !olderPagePrecedesCachedHistory(bridgePage.messages, fetchedWindow)
      ) {
        console.warn(`[SessionStore] History shifted while bridging ${sessionId}; retaining cached suffix.`);
        return { applied: false, changed: false, deferred: false };
      }

      fetchedWindow = bridgeMerge.messages;
      oldestFetchedPage = bridgePage;
      bridgeRowsFetched += bridgePage.messages.length;
      mergedPage = mergeLatestServerPage(previousServerMessages, fetchedWindow);

      if (!bridgePage.hasMore) {
        reachedStartOfHistory = true;
        break;
      }
    }

    if (reachedStartOfHistory) {
      nextServerMessages = fetchedWindow;
      nextHasMore = false;
    } else if (mergedPage.overlapLength > 0) {
      nextServerMessages = mergedPage.messages;
      nextHasMore = resolveLatestPagePagination(
        previousServerMessages.length,
        nextServerMessages.length,
        previousHasMore,
        oldestFetchedPage.hasMore,
      ).hasMore;
    }
  }

  let changed = false;
  if (
    latestPage.tokenUsage !== undefined
    && !hasEquivalentTokenUsage(latestPage.tokenUsage, slot.tokenUsage)
  ) {
    slot.tokenUsage = latestPage.tokenUsage;
    changed = true;
  }

  if (!nextServerMessages) {
    console.warn(`[SessionStore] Could not bridge latest history for ${sessionId}; retaining cached suffix.`);
    return { applied: false, changed, deferred: false };
  }

  slot.serverMessages = nextServerMessages;
  slot.total = latestPage.total;
  slot.offset = nextServerMessages.length;
  slot.hasMore = nextHasMore;
  slot._olderPrefetch = null;
  slot.checklist = latestPage.checklist;
  slot.fetchedAt = latestPage.requestedAt;
  adoptBackgroundLaunchStates(slot, latestPage);
  slot.realtimeMessages = pruneRealtimeSupersededByServer(
    slot.serverMessages,
    slot.realtimeMessages,
  );
  recomputeMergedIfNeeded(slot);

  return { applied: true, changed: true, deferred: false };
}

/**
 * One `fetchMore`: prepends the next older page to a slot. `changed` and
 * `prependedCount` hold what was applied so far, also when a request throws.
 */
class OlderPageLoad {
  changed = false;
  prependedCount = 0;

  constructor(
    private readonly sessionId: string,
    private readonly slot: SessionSlot,
    private readonly limit: number,
    private readonly canRequest: CanRequestHistory,
  ) {}

  async run(): Promise<void> {
    // A tail-relative offset can shift while JSONL is still growing. One
    // bounded latest-page reconciliation realigns the cache, after which
    // the older-page request is retried once with the new raw-row offset.
    for (let attempt = 0; attempt < 2 && this.slot.hasMore && this.canRequest(); attempt++) {
      const retry = await this.attempt(attempt > 0);
      if (!retry) return;
    }
  }

  /** True when the page shifted and the latest page was realigned, so the read is worth retrying. */
  private async attempt(isRetry: boolean): Promise<boolean> {
    const { slot } = this;
    const cachedMessages = slot.serverMessages;
    const expectedTotal = slot.total;
    const request = { limit: this.limit, offset: slot.offset };
    // A prefetched page is checked below like any other: if the transcript grew since it
    // was read, the shift check reconciles exactly as for a page read now.
    const data = (await takeOlderPrefetch(slot, request)) ?? await requestSessionHistoryPage(this.sessionId, request);
    const olderMerge = mergeOlderServerPage(cachedMessages, data.messages);
    const shiftedWhileFetching = (
      data.total !== expectedTotal
      || olderMerge.overlapLength > 0
      || !olderPagePrecedesCachedHistory(data.messages, cachedMessages)
    );
    if (shiftedWhileFetching) return this.realign(isRetry);

    slot.serverMessages = olderMerge.messages;
    slot.hasMore = data.hasMore;
    slot.total = data.total;
    slot.offset = slot.serverMessages.length;
    this.prependedCount = olderMerge.prependedCount;
    adoptBackgroundLaunchStates(slot, data);
    if (data.tokenUsage !== undefined) {
      slot.tokenUsage = data.tokenUsage;
    }
    recomputeMergedIfNeeded(slot);
    this.changed = true;
    return false;
  }

  private async realign(isRetry: boolean): Promise<boolean> {
    if (isRetry || !this.canRequest()) return false;
    const latestResult = await refreshLatestSlotFromServer(
      this.sessionId,
      this.slot,
      SESSION_MESSAGES_PAGE_SIZE,
      this.canRequest,
    );
    this.changed = this.changed || latestResult.changed;
    return latestResult.applied;
  }
}

// ─── Stale threshold ─────────────────────────────────────────────────────────

const STALE_THRESHOLD_MS = 30_000;

const MAX_REALTIME_MESSAGES = 500;

// ─── Hook ────────────────────────────────────────────────────────────────────

export function useSessionStore() {
  const storeRef = useRef(new Map<string, SessionSlot>());
  const activeSessionIdRef = useRef<string | null>(null);
  // Bump to force re-render — only when the active session's data changes.
  // Session ids are stable for the whole conversation lifetime (the backend
  // allocates them before the first send), so slots are keyed directly with
  // no alias/redirect indirection.
  const [, setTick] = useState(0);
  const notify = useCallback((sessionId: string) => {
    if (sessionId === activeSessionIdRef.current) {
      setTick(n => n + 1);
    }
  }, []);

  const setActiveSession = useCallback((sessionId: string | null) => {
    activeSessionIdRef.current = sessionId;
  }, []);

  const getSlot = useCallback((sessionId: string): SessionSlot => {
    const store = storeRef.current;
    if (!store.has(sessionId)) {
      store.set(sessionId, createEmptySlot());
    }
    return store.get(sessionId)!;
  }, []);

  /**
   * Fetch messages from the provider sessions endpoint and populate serverMessages.
   *
   * Provider and project metadata are resolved server-side from `sessionId`.
   * The endpoint returns the standard `{ success, data }` envelope.
   */
  const fetchFromServer = useCallback(async (
    sessionId: string,
    opts: {
      limit?: number | null;
      offset?: number;
      canRequest?: CanRequestHistory;
    } = {},
  ) => {
    const slot = getSlot(sessionId);
    slot.status = 'loading';
    notify(sessionId);

    return enqueueHistoryMutation(slot, async () => {
      const { canRequest = () => true, ...requestOptions } = opts;
      if (!canRequest()) {
        slot.status = 'idle';
        notify(sessionId);
        return null;
      }

      try {
        const data = await requestSessionHistoryPage(sessionId, requestOptions);
        slot.serverMessages = data.messages;
        slot.total = data.total;
        slot.hasMore = data.hasMore;
        slot.offset = (requestOptions.offset ?? 0) + data.messages.length;
        slot._olderPrefetch = null;
        slot.checklist = data.checklist;
        slot.fetchedAt = data.requestedAt;
        slot.status = 'idle';
        adoptBackgroundLaunchStates(slot, data);
        slot.realtimeMessages = pruneRealtimeSupersededByServer(
          slot.serverMessages,
          slot.realtimeMessages,
        );
        recomputeMergedIfNeeded(slot);
        if (data.tokenUsage !== undefined) {
          slot.tokenUsage = data.tokenUsage;
        }

        notify(sessionId);
        return slot;
      } catch (error) {
        console.error(`[SessionStore] fetch failed for ${sessionId}:`, error);
        slot.status = 'error';
        notify(sessionId);
        return slot;
      }
    });
  }, [getSlot, notify]);

  /**
   * Load older (paginated) messages and prepend to serverMessages.
   */
  const fetchMore = useCallback(async (
    sessionId: string,
    opts: {
      limit?: number;
      canRequest?: CanRequestHistory;
    } = {},
  ) => {
    const slot = getSlot(sessionId);
    return enqueueHistoryMutation(slot, async () => {
      const canRequest = opts.canRequest ?? (() => true);
      if (!slot.hasMore || !canRequest()) return { slot, prependedCount: 0 };

      const load = new OlderPageLoad(sessionId, slot, opts.limit ?? SESSION_MESSAGES_PAGE_SIZE, canRequest);
      try {
        await load.run();
      } catch (error) {
        console.error(`[SessionStore] fetchMore failed for ${sessionId}:`, error);
      }
      if (load.changed) notify(sessionId);
      return { slot, prependedCount: load.prependedCount };
    });
  }, [getSlot, notify]);

  /**
   * Append a realtime (WebSocket) message to the correct session slot.
   * This works regardless of which session is actively viewed.
   */
  /**
   * Drops the message carrying `anchorId` and everything after it.
   *
   * Sent when an already-sent message is edited: the replacement streams in
   * from the provider, so the rows it supersedes have to go first or the
   * transcript shows the question twice. Runs on every subscribed client, not
   * just the one that made the edit.
   */
  const truncateAt = useCallback((sessionId: string, anchorId: string) => {
    const slot = storeRef.current.get(sessionId);
    if (!slot) return;

    const cutIndex = slot.serverMessages.findIndex(
      (message) => message.transcriptAnchorId === anchorId,
    );
    if (cutIndex < 0) return;

    slot.serverMessages = slot.serverMessages.slice(0, cutIndex);
    // Anything already streamed belonged to the turn being replaced — except
    // the replacement itself. The client that made the edit appends its
    // optimistic echo before the server acknowledges, so clearing live rows
    // outright took the message the user had just sent with it, and it only
    // came back when the run finished and the transcript was re-read.
    // Only the last one: a send that was refused leaves its echo behind, so a
    // second attempt at the same message would otherwise survive the cut
    // alongside the abandoned first and show the user both.
    const replacements = slot.realtimeMessages.filter(
      (message) => message.replacesAnchorId === anchorId,
    );
    slot.realtimeMessages = replacements.length > 0
      // Stamped here because this is the only place that knows how much of the
      // conversation survived, which is what tells the echo apart from the
      // turns it now sits after.
      ? [{ ...replacements[replacements.length - 1], replacesAfterRowCount: cutIndex }]
      : EMPTY;
    // `total` counts what the server would serve; it is about to be re-fetched
    // anyway, but leaving it high makes the pager offer pages that do not exist.
    slot.total = slot.serverMessages.length;
    slot.offset = slot.serverMessages.length;
    slot._olderPrefetch = null;
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [notify]);

  const appendRealtime = useCallback((sessionId: string, msg: NormalizedMessage) => {
    const slot = getSlot(sessionId);
    const normalizedMessage =
      msg.sessionId === sessionId
        ? msg
        : { ...msg, sessionId };
    let updated = [...slot.realtimeMessages, normalizedMessage];
    if (updated.length > MAX_REALTIME_MESSAGES) {
      updated = updated.slice(-MAX_REALTIME_MESSAGES);
    }
    slot.realtimeMessages = updated;
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [getSlot, notify]);

  /**
   * [local] Withdraws one live row by id: the optimistic echo of a send the
   * server refused before it became a turn, which no history refresh would
   * ever replace. Persisted rows are left alone.
   */
  const removeRealtime = useCallback((sessionId: string, messageId: string) => {
    const slot = storeRef.current.get(sessionId);
    if (!slot || !slot.realtimeMessages.some((message) => message.id === messageId)) {
      return;
    }
    slot.realtimeMessages = slot.realtimeMessages.filter((message) => message.id !== messageId);
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [notify]);

  /**
   * Refreshes only the persisted tail and stitches it onto the contiguous
   * cached suffix. Large turns request a small offset bridge rather than the
   * whole transcript, and the final state is applied atomically.
   */
  const refreshLatestFromServer = useCallback(async (
    sessionId: string,
    opts: {
      limit?: number;
      canRequest?: CanRequestHistory;
    } = {},
  ) => {
    const slot = getSlot(sessionId);

    return enqueueHistoryMutation(slot, async () => {
      try {
        const result = await refreshLatestSlotFromServer(
          sessionId,
          slot,
          opts.limit ?? SESSION_MESSAGES_PAGE_SIZE,
          opts.canRequest,
        );
        if (result.changed) notify(sessionId);
        return { slot, ...result };
      } catch (error) {
        console.error(`[SessionStore] latest refresh failed for ${sessionId}:`, error);
        return { slot, applied: false, changed: false, deferred: false };
      }
    });
  }, [getSlot, notify]);

  /**
   * [local] Requests the next older page ahead of `fetchMore`, while the reader is still scrolling
   * toward the top, so the rows are in hand when they reach it. Nothing is inserted here: the
   * rows go in where they always did, at the top, so the scroll position is never adjusted
   * mid-fling (Safari stops momentum on any scrollTop write). One prefetch per offset.
   * Resolves when the page has arrived (or failed); undefined when nothing was requested.
   */
  const prefetchOlder = useCallback((
    sessionId: string,
    opts: { limit?: number; canRequest?: CanRequestHistory } = {},
  ): Promise<void> | undefined => {
    const slot = storeRef.current.get(sessionId);
    if (!slot?.fetchedAt || !slot.hasMore || slot.status === 'loading') return undefined;
    if (slot._olderPrefetch?.offset === slot.offset || !(opts.canRequest ?? (() => true))()) return undefined;
    const request = { limit: opts.limit ?? SESSION_MESSAGES_PAGE_SIZE, offset: slot.offset };
    const prefetch: OlderPagePrefetch = {
      ...request,
      page: requestSessionHistoryPage(sessionId, request).then((page) => {
        prefetch.ready = true;
        return page;
      }, () => null),
      ready: false,
    };
    slot._olderPrefetch = prefetch;
    return prefetch.page.then(() => undefined);
  }, []);

  /** [local] Whether the next older page was read ahead and has arrived, so fetchMore costs no wait. */
  const isOlderPageReady = useCallback((sessionId: string) => {
    const slot = storeRef.current.get(sessionId);
    return Boolean(slot?._olderPrefetch?.ready && slot._olderPrefetch.offset === slot.offset);
  }, []);

  /**
   * Check if a session's data is stale (>30s old).
   */
  const isStale = useCallback((sessionId: string) => {
    const slot = storeRef.current.get(sessionId);
    if (!slot) return true;
    return Date.now() - slot.fetchedAt > STALE_THRESHOLD_MS;
  }, []);

  /**
   * Update or create a streaming message (accumulated text so far).
   * Uses a well-known ID so subsequent calls replace the same message.
   */
  const updateStreaming = useCallback((sessionId: string, accumulatedText: string, msgProvider: LLMProvider) => {
    const slot = getSlot(sessionId);
    const streamId = `__streaming_${sessionId}`;
    const idx = slot.realtimeMessages.findIndex(m => m.id === streamId);
    const msg: NormalizedMessage = {
      id: streamId,
      sessionId,
      // When the reply started, kept by every later flush: the row's render
      // key derives from its timestamp, so a fresh one per flush remounted
      // the whole reply ten times a second (re-parsing and re-highlighting all
      // of it, and dropping a selection the reader had started inside it).
      timestamp: idx >= 0 ? slot.realtimeMessages[idx].timestamp : new Date().toISOString(),
      provider: msgProvider,
      kind: 'stream_delta',
      content: accumulatedText,
    };
    if (idx >= 0) {
      slot.realtimeMessages = [...slot.realtimeMessages];
      slot.realtimeMessages[idx] = msg;
    } else {
      slot.realtimeMessages = [...slot.realtimeMessages, msg];
    }
    recomputeMergedIfNeeded(slot);
    notify(sessionId);
  }, [getSlot, notify]);

  /**
   * Finalize streaming: convert the streaming message to a regular text message.
   * The well-known streaming ID is replaced with a unique text message ID.
   */
  const finalizeStreaming = useCallback((sessionId: string) => {
    const slot = storeRef.current.get(sessionId);
    if (!slot) return;
    const streamId = `__streaming_${sessionId}`;
    const idx = slot.realtimeMessages.findIndex(m => m.id === streamId);
    if (idx >= 0) {
      const stream = slot.realtimeMessages[idx];
      slot.realtimeMessages = [...slot.realtimeMessages];
      slot.realtimeMessages[idx] = {
        ...stream,
        id: `text_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        kind: 'text',
        role: 'assistant',
      };
      recomputeMergedIfNeeded(slot);
      notify(sessionId);
    }
  }, [notify]);

  /**
   * Get merged messages for a session (for rendering).
   */
  const getMessages = useCallback((sessionId: string): NormalizedMessage[] => {
    return storeRef.current.get(sessionId)?.merged ?? EMPTY;
  }, []);

  /**
   * Get session slot (for status, pagination info, etc.).
   */
  const getSessionSlot = useCallback((sessionId: string): SessionSlot | undefined => {
    return storeRef.current.get(sessionId);
  }, []);

  return useMemo(() => ({
    fetchFromServer,
    fetchMore,
    prefetchOlder,
    isOlderPageReady,
    appendRealtime,
    removeRealtime,
    truncateAt,
    refreshLatestFromServer,
    setActiveSession,
    isStale,
    updateStreaming,
    finalizeStreaming,
    getMessages,
    getSessionSlot,
  }), [
    fetchFromServer, fetchMore, prefetchOlder, isOlderPageReady, appendRealtime, removeRealtime, truncateAt, refreshLatestFromServer,
    setActiveSession, isStale, updateStreaming, finalizeStreaming,
    getMessages, getSessionSlot,
  ]);
}

/** Full store API returned by useSessionStore; chat hooks take it as a parameter. */
export type SessionStore = ReturnType<typeof useSessionStore>;
