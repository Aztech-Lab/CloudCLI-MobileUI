import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type { BackgroundTaskSummary,ServerEvent,MarkSessionIdle,MarkSessionProcessing,PendingPermissionRequest,ProjectSession,LLMProvider,NormalizedMessage,GetSessionActivity,MarkSessionBackground,SideQuestionEvent,SteerOutcome } from '@/shared/types';
import { showCompletionTitleIndicator } from '@/modules/chat/utils/pageTitleNotification';
import { playChatCompletionSound, playNotificationSound } from '@/shared/utils';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import { liveTokensStore } from '@/modules/chat/hooks/useLiveTokens';
import { sideQuestionStore } from '@/modules/chat/hooks/useSideQuestions';
import { collectRunningBackgroundTasks, listRunningBackgroundLaunches, readBackgroundTaskId, readBackgroundTaskStatus } from '@/modules/chat/utils/backgroundTasks';
import { isTranscriptRowKind } from '@/modules/chat/utils/realtimeFrameKinds';
import type { ControlFrameKind, TranscriptRowKind } from '@/modules/chat/utils/realtimeFrameKinds';

const isActionablePermissionRequest = (request: { toolName?: unknown } | null | undefined): boolean => {
  return request?.toolName !== 'ExitPlanMode' && request?.toolName !== 'exit_plan_mode';
};

const hasActionablePermissionRequests = (requests: Array<{ toolName?: unknown }> | null | undefined): boolean => {
  return Array.isArray(requests) && requests.some((request) => isActionablePermissionRequest(request));
};

type UseChatRealtimeHandlersArgs = {
  isActive: boolean;
  subscribe: (listener: (event: ServerEvent) => void) => () => void;
  provider: LLMProvider;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  setTokenBudget: (budget: Record<string, unknown> | null) => void;
  pendingPermissionRequests: PendingPermissionRequest[];
  setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>;
  streamTimerRef: MutableRefObject<number | null>;
  accumulatedStreamRef: MutableRefObject<string>;
  /**
   * Highest live `seq` observed per session. Essential for reconnect catch-up:
   * `chat.subscribe` sends this value as `lastSeq` so the server replays only
   * the events this client actually missed. Written here on every sequenced
   * frame; read wherever a `chat.subscribe` is sent (session open, reconnect).
   */
  lastSeqRef: MutableRefObject<Map<string, number>>;
  /** When each session's `chat.subscribe` was last sent; guards stale idle acks. */
  statusCheckSentAtRef: MutableRefObject<Map<string, number>>;
  onSessionProcessing?: MarkSessionProcessing;
  onSessionIdle?: MarkSessionIdle;
  /** Reports the tasks a session still runs once its turn ends, so it reads as background work rather than idle. */
  onSessionBackground?: MarkSessionBackground;
  getSessionActivity?: GetSessionActivity;
  onWebSocketReconnect?: () => void;
  requestLatestMessages: (sessionId: string, allowNetwork?: boolean) => Promise<void>;
  sessionStore: SessionStore;
  /**
   * Reports what became of a message sent into a running turn, so the
   * composer can settle its card: the server's acceptance or refusal, and —
   * for every live user message, steered or not — `delivered` with its id.
   */
  onSteerOutcome?: (sessionId: string, messageId: string, outcome: SteerOutcome) => void;
  /**
   * [local] The server could not add a sent message to the session's running
   * process without stopping its background work, and started nothing for
   * it. The composer takes the message back and asks again; false means it
   * did not send that message.
   */
  onAdoptRefused?: (sessionId: string, messageId: string) => boolean;
  /**
   * [local] The server refused a send because a turn was already running
   * (one Claude started on its own to report background work). The composer
   * sends the message into that turn; false means it did not send that message.
   */
  onRunInProgress?: (sessionId: string, messageId: string) => boolean;
  /**
   * [local] A "Move to background" on a running tool call moved nothing (the
   * call had already returned, or the CLI cannot). Not a failure of the run,
   * so the session is not idled; the tool card says it did not work.
   */
  onBackgroundTaskRefused?: (sessionId: string, toolUseId: string) => void;
};

/* ------------------------------------------------------------------ */
/*  Hook                                                              */
/* ------------------------------------------------------------------ */

/**
 * Routes server events into the session store and processing-state map.
 *
 * This is intentionally a thin reducer over the unified `kind`-based
 * protocol: every frame is keyed by the stable app session id, so there is
 * no session-id handoff, no provider branching, and no navigation here.
 * Sidebar events (`session_upserted`, `loading_progress`) are handled by
 * `useProjectsState`, not in this hook.
 */
export function useChatRealtimeHandlers({
  isActive,
  subscribe,
  provider,
  selectedSession,
  currentSessionId,
  setTokenBudget,
  pendingPermissionRequests,
  setPendingPermissionRequests,
  streamTimerRef,
  accumulatedStreamRef,
  lastSeqRef,
  statusCheckSentAtRef,
  onSessionProcessing,
  onSessionIdle,
  onSessionBackground,
  getSessionActivity,
  onWebSocketReconnect,
  requestLatestMessages,
  sessionStore,
  onSteerOutcome,
  onAdoptRefused,
  onRunInProgress,
  onBackgroundTaskRefused,
}: UseChatRealtimeHandlersArgs) {
  // Session switches can send `chat.subscribe` before this effect has a chance
  // to rebind the websocket listener. Read the visible session id from a ref
  // so a fast `chat_subscribed` ack is matched against the current view, not
  // the previous render's closed-over selection.
  // Written in a layout effect: before any socket event can run after the commit,
  // and never from a render React throws away.
  const activeViewSessionId = selectedSession?.id || currentSessionId || null;
  const activeViewSessionIdRef = useRef<string | null>(activeViewSessionId);
  const isActiveRef = useRef(isActive);
  useLayoutEffect(() => {
    activeViewSessionIdRef.current = activeViewSessionId;
    isActiveRef.current = isActive;
  }, [activeViewSessionId, isActive]);

  // Keep the latest pending-permission snapshot available to the websocket
  // listener so back-to-back permission events can dedupe and re-arm the
  // notification sound before React finishes a rerender.
  const pendingPermissionRequestsRef = useRef(pendingPermissionRequests);

  useEffect(() => {
    pendingPermissionRequestsRef.current = pendingPermissionRequests;
  }, [pendingPermissionRequests]);

  useEffect(() => {
    // What a session that has finished responding is left with: the tasks it
    // launched that are still running, or nothing, which marks it idle. The
    // store's records are what the transcript's cards fold their live status
    // from, so this reads the same answer they draw.
    const reportRemainingBackgroundWork = (sid: string) => {
      onSessionBackground?.(sid, collectRunningBackgroundTasks(normalizedToChatMessages(sessionStore.getMessages(sid))));
    };

    const flushStreaming = (sid: string | null) => {
      if (streamTimerRef.current) {
        clearTimeout(streamTimerRef.current);
        streamTimerRef.current = null;
      }
      if (sid && accumulatedStreamRef.current) {
        sessionStore.updateStreaming(sid, accumulatedStreamRef.current, provider);
      }
    };

    const setPendingPermissions = (next: PendingPermissionRequest[]) => {
      pendingPermissionRequestsRef.current = next;
      setPendingPermissionRequests(next);
    };

    const appendErrorRow = (sid: string, content: unknown) => {
      sessionStore.appendRealtime(sid, {
        id: `protocol_error_${Date.now()}`,
        sessionId: sid,
        timestamp: new Date().toISOString(),
        provider,
        kind: 'error',
        content: String(content || 'Request failed'),
      } as NormalizedMessage);
    };

    // A refused ✕ on a task whose end never reached this client (its process
    // went away, say): settles its card and chip instead of reporting a
    // failure the user can do nothing about. True when it did.
    const settleGoneTask = (sid: string, taskId: string): boolean => {
      const rows = normalizedToChatMessages(sessionStore.getMessages(sid))
        .filter((message) => readBackgroundTaskId(message) === taskId);
      // A resumed agent can name the task on more than one running row.
      const launches = listRunningBackgroundLaunches(rows);
      for (const launch of launches) {
        handleEvent({
          kind: 'task_status',
          event: 'updated',
          id: `task_gone_${launch.toolId}`,
          sessionId: sid,
          provider,
          timestamp: new Date().toISOString(),
          taskId,
          toolUseId: launch.toolId,
          status: 'stopped',
        });
      }
      // Or its end arrived before the refusal: the card has settled already.
      return launches.length > 0 || rows.some((message) => {
        const status = readBackgroundTaskStatus(message);
        return status !== undefined && status !== 'running';
      });
    };

    // A refused or failed stop request is not about the run, and idling on
    // it would drop a response in flight on that session. Nor is a refused
    // "stop all background work".
    const PROTOCOL_ERRORS_THAT_KEEP_THE_RUN = new Set(['NO_SUCH_TASK', 'TASK_ID_REQUIRED', 'TASK_STOP_FAILED', 'NO_BACKGROUND_WORK']);

    /** Handles one frame; `sid` is the session it names, else the viewed one. */
    type FrameHandler = (msg: ServerEvent, sid: string | null, viewedSessionId: string | null) => void;
    const ownedElsewhere: FrameHandler = () => {};

    // Side effects of a transcript row, after it is stored. 'error' is an
    // informational message row, not a terminal event — providers emit it for
    // mid-run stderr output too. Run teardown is always signalled by the
    // unified 'complete' that follows.
    const rowEffects: Partial<Record<TranscriptRowKind, FrameHandler>> = {
      // A user message on the live stream is a steered message the agent just
      // read (the turn's own prompt is never echoed); the composer drops its
      // card if it is one of its own.
      text: (msg, sid) => {
        if (sid && msg.role === 'user' && typeof msg.id === 'string') {
          onSteerOutcome?.(sid, msg.id, 'delivered');
        }
      },
      task_status: (msg, sid, viewedSessionId) => {
        // A task's notification, or the patch that killed it, can leave a
        // session that was only doing background work with nothing left
        // to do. A turn in flight is left alone: its `complete` reports.
        if (
          sid
          && (msg.event === 'notification' || msg.event === 'updated')
          && getSessionActivity?.(sid)?.background
        ) {
          reportRemainingBackgroundWork(sid);
        }
        // The notification carries only a summary; the task's actual result
        // is folded onto its card by the history reader, so a card that
        // just settled live shows it only after a sync — the same sync a
        // turn's `complete` triggers. Without it the result waited for a
        // manual reload.
        if (sid && sid === viewedSessionId && msg.event === 'notification') {
          void requestLatestMessages(sid, isActiveRef.current);
        }
      },
    };

    // Every frame that is not a row, routed to its owner. Never stored.
    const controlHandlers: Record<ControlFrameKind, FrameHandler> = {
      websocket_reconnected: () => {
        onWebSocketReconnect?.();
      },

      // An already-sent message was replaced. Every client watching this
      // session drops the superseded turns before the replacement streams
      // in, so a second tab does not end up showing the question twice.
      history_truncated: (msg, sid) => {
        if (sid && typeof msg.anchorId === 'string') {
          sessionStore.truncateAt(sid, msg.anchorId);
        }
      },

      // Ack for chat.subscribe: authoritative processing state plus any
      // pending tool-permission prompts for the run.
      chat_subscribed: (msg, sid, viewedSessionId) => {
        if (!sid) return;

        if (msg.isProcessing) {
          onSessionProcessing?.(sid);
        } else if (msg.background === true && Array.isArray(msg.tasks) && msg.tasks.length > 0) {
          // [local] No turn running, but background work is: show it now
          // (strip, composer state) rather than as idle until the next poll.
          onSessionBackground?.(sid, msg.tasks as BackgroundTaskSummary[]);
        } else {
          // Idle ack: ignore it if a newer request started after the
          // subscribe was sent — the ack describes the older state.
          onSessionIdle?.(sid, {
            ifStartedBefore: statusCheckSentAtRef.current.get(sid),
          });
        }

        if (sid === viewedSessionId && Array.isArray(msg.pendingPermissions)) {
          const nextPendingPermissionRequests = msg.pendingPermissions as PendingPermissionRequest[];
          const hadActionablePermissionRequests = hasActionablePermissionRequests(pendingPermissionRequestsRef.current);
          setPendingPermissions(nextPendingPermissionRequests);
          if (hasActionablePermissionRequests(nextPendingPermissionRequests) && !hadActionablePermissionRequests) {
            void playNotificationSound();
          }
        }
      },

      // [local] Claude started a turn on its own to report finished
      // background work. It is a reply like any other: running, stoppable,
      // and a message sent now goes into it.
      turn_started: (_msg, sid) => {
        if (sid) {
          onSessionProcessing?.(sid, { statusText: null, canInterrupt: true });
        }
      },

      // Only the tab that sent the message gets this.
      chat_steer_accepted: (msg, sid) => {
        if (sid && typeof msg.messageId === 'string') {
          onSteerOutcome?.(sid, msg.messageId, 'accepted');
        }
      },

      // [local] The answer to a withdraw (`chat.cancel-steer`), sent only to
      // the tab that asked.
      chat_steer_cancelled: (msg, sid) => {
        if (sid && typeof msg.messageId === 'string') {
          onSteerOutcome?.(sid, msg.messageId, msg.cancelled === true ? 'withdrawn' : 'notWithdrawn');
        }
      },

      protocol_error: (msg, sid) => {
        // A message sent into a turn that had already ended. The run is not
        // failing — it finished — so nothing is shown or idled here; the
        // composer sends the message as the next turn instead.
        if (sid && msg.code === 'STEER_UNAVAILABLE' && typeof msg.messageId === 'string') {
          onSteerOutcome?.(sid, msg.messageId, 'refused');
          return;
        }
        // [local] A send that met a turn it did not know of (one Claude
        // started on its own): the composer sends it into that turn.
        if (
          sid
          && msg.code === 'RUN_IN_PROGRESS'
          && typeof msg.messageId === 'string'
          && onRunInProgress?.(sid, msg.messageId)
        ) {
          return;
        }
        // [local] A message the server could not add to the session's
        // running process without stopping its background work. Nothing
        // was started and the work still runs, so the session is not
        // idled; the run's `complete` follows and settles it.
        if (sid && msg.code === 'ADOPT_UNAVAILABLE') {
          if (!(typeof msg.messageId === 'string' && onAdoptRefused?.(sid, msg.messageId))) {
            // Not a message this tab can put back: say it was not sent.
            appendErrorRow(sid, msg.error);
          }
          return;
        }
        // [local] "Move to background" moved nothing: the tool card says so.
        // The run goes on, so nothing is idled or added to the transcript.
        if (sid && msg.code === 'BACKGROUND_UNAVAILABLE') {
          if (typeof msg.toolUseId === 'string') {
            onBackgroundTaskRefused?.(sid, msg.toolUseId);
          }
          return;
        }
        console.error('[Chat] Protocol error:', msg.code, msg.error);
        if (sid && msg.code === 'NO_SUCH_TASK' && typeof msg.taskId === 'string' && settleGoneTask(sid, msg.taskId)) {
          return;
        }
        if (sid) {
          // Surface the failure in the conversation and stop the spinner —
          // the run never started (or was rejected), so no `complete` follows.
          if (!PROTOCOL_ERRORS_THAT_KEEP_THE_RUN.has(String(msg.code))) {
            onSessionIdle?.(sid);
          }
          appendErrorRow(sid, msg.error);
        }
      },

      // A side question never touches the session's transcript: it goes to
      // the side-question store, for whichever session it names.
      side_question: (msg) => {
        sideQuestionStore.applyEvent(msg as unknown as SideQuestionEvent);
      },

      // Sidebar events, owned by useProjectsState.
      session_upserted: ownedElsewhere,
      loading_progress: ownedElsewhere,
      // Owned by useScheduledMessages, which reads the composer banner's list again.
      scheduled_messages_changed: ownedElsewhere,
      // Owned by the plan-usage pill's own subscription; it names no session.
      plan_usage: ownedElsewhere,
      // The answer to WebSocketContext's liveness ping after a resume; it names no session.
      connection_pong: ownedElsewhere,
      // Swallowed by the server's session writer; never forwarded.
      session_created: ownedElsewhere,

      // [local] The live output-token counts, for the activity tab and the
      // agent cards (docs/fork/LIVE_TOKENS.md).
      live_tokens: (msg, sid) => {
        if (sid) {
          liveTokensStore.apply(sid, msg);
        }
      },

      // Streaming: buffered, so a fast reply re-renders at most every 100 ms.
      stream_delta: (msg, sid, viewedSessionId) => {
        const text = (msg.content as string) || '';
        if (!text) return;
        accumulatedStreamRef.current += text;
        if (!streamTimerRef.current) {
          streamTimerRef.current = window.setTimeout(() => {
            streamTimerRef.current = null;
            if (sid) {
              sessionStore.updateStreaming(sid, accumulatedStreamRef.current, provider);
            }
          }, 100);
        }
        // Also route to store for non-active sessions
        if (sid && sid !== viewedSessionId) {
          sessionStore.appendRealtime(sid, msg as unknown as NormalizedMessage);
        }
      },

      stream_end: (_msg, sid) => {
        flushStreaming(sid);
        if (sid) {
          sessionStore.finalizeStreaming(sid);
        }
        accumulatedStreamRef.current = '';
      },

      complete: (msg, sid, viewedSessionId) => {
        // Flush any remaining streaming state
        const hadStreamedText = Boolean(accumulatedStreamRef.current);
        flushStreaming(sid);
        if (sid && hadStreamedText) {
          sessionStore.finalizeStreaming(sid);
        }
        accumulatedStreamRef.current = '';
        // [local] The turn's count goes with it, so the next turn starts hidden.
        if (sid) {
          liveTokensStore.endTurn(sid);
        }

        // `complete` is the unified terminal event — every provider run ends
        // with exactly one, regardless of success, failure, or abort. The
        // indicator derives from the processing map, so the entry changes
        // immediately and atomically: a turn that ended with tasks still
        // running leaves the session as background work — the CLI is held
        // open for them — and any other leaves it idle. An abort releases
        // the CLI and takes that work down with it.
        // [local] Except a Stop that ended only the turn written into the
        // running process (`backgroundContinues`): the work it did not
        // start keeps running, so the session goes back to it.
        if (sid && (!msg.aborted || msg.backgroundContinues)) {
          reportRemainingBackgroundWork(sid);
        } else {
          onSessionIdle?.(sid);
        }
        if (sid === viewedSessionId) {
          // [local] A turn written into a running process ends while the
          // background work's own requests still wait for an answer; that
          // `complete` lists them, so their prompts stay. Any other
          // `complete` carries none and clears every prompt, as before.
          setPendingPermissions(Array.isArray(msg.pendingPermissions)
            ? msg.pendingPermissions as PendingPermissionRequest[]
            : []);
        }

        // Abort was requested — the complete event confirms it. No further
        // UI action is needed beyond clearing the entry above.
        if (msg.aborted) return;

        // Celebrate only successful runs (failed runs end with success: false).
        if (msg.success !== false) {
          showCompletionTitleIndicator();
          void playChatCompletionSound();
        }

        // The session id is stable for the whole conversation (allocated
        // before the first send), so the only follow-up is syncing the
        // viewed conversation with the now-persisted transcript.
        if (sid && sid === viewedSessionId) {
          void requestLatestMessages(sid, isActiveRef.current);
        }
      },

      permission_request: (msg, sid, viewedSessionId) => {
        if (!msg.requestId) return;
        if (isActionablePermissionRequest({ toolName: msg.toolName })) {
          void playNotificationSound();
        }
        if (sid === viewedSessionId) {
          const previous = pendingPermissionRequestsRef.current;
          if (!previous.some((request) => request.requestId === msg.requestId)) {
            setPendingPermissions([...previous, {
              requestId: msg.requestId as string,
              toolName: (msg.toolName as string) || 'UnknownTool',
              input: msg.input,
              context: msg.context,
              sessionId: sid || null,
              receivedAt: new Date(),
            }]);
          }
        }
        if (sid) {
          onSessionProcessing?.(sid);
        }
      },

      // Arrives when any client answers the prompt: it retracts a replayed
      // `permission_request` after a mid-run refresh and clears the prompt in
      // other tabs watching the same run.
      permission_resolved: (msg, sid, viewedSessionId) => dropPermissionRequest(msg, sid, viewedSessionId),
      permission_cancelled: (msg, sid, viewedSessionId) => dropPermissionRequest(msg, sid, viewedSessionId),

      status: (msg, sid, viewedSessionId) => {
        if (msg.text === 'token_budget' && msg.tokenBudget) {
          // The counter shows the viewed session's context; budgets from
          // other concurrently running sessions must not overwrite it.
          if (sid === viewedSessionId) {
            setTokenBudget(msg.tokenBudget as Record<string, unknown>);
          }
        } else if (msg.text && sid) {
          onSessionProcessing?.(sid, {
            statusText: msg.text as string,
            canInterrupt: msg.canInterrupt !== false,
          });
        }
      },
    };

    function dropPermissionRequest(msg: ServerEvent, sid: string | null, viewedSessionId: string | null) {
      if (msg.requestId && sid === viewedSessionId) {
        setPendingPermissions(pendingPermissionRequestsRef.current.filter(
          (request: PendingPermissionRequest) => request.requestId !== msg.requestId,
        ));
      }
    }

    // A Map, so a frame's kind is never looked up on Object.prototype.
    const controlHandlerByKind = new Map<string, FrameHandler>(Object.entries(controlHandlers));

    function handleEvent(msg: ServerEvent) {
      if (!msg.kind) {
        return;
      }

      const viewedSessionId = activeViewSessionIdRef.current;
      const sid = (typeof msg.sessionId === 'string' && msg.sessionId) || viewedSessionId;

      // Record replay progress for every sequenced live event.
      if (sid && typeof msg.seq === 'number') {
        const known = lastSeqRef.current.get(sid) ?? 0;
        if (msg.seq > known) {
          lastSeqRef.current.set(sid, msg.seq);
        }
      }

      if (isTranscriptRowKind(msg.kind)) {
        if (sid) {
          sessionStore.appendRealtime(sid, msg as unknown as NormalizedMessage);
          rowEffects[msg.kind]?.(msg, sid, viewedSessionId);
        }
        return;
      }

      const handle = controlHandlerByKind.get(msg.kind);
      if (handle) {
        handle(msg, sid, viewedSessionId);
      } else if (import.meta.env.DEV) {
        console.warn(`[Chat] Dropped a live frame of unknown kind "${msg.kind}"`);
      }
    }

    return subscribe(handleEvent);
  }, [
    subscribe,
    provider,
    selectedSession,
    currentSessionId,
    setTokenBudget,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    streamTimerRef,
    accumulatedStreamRef,
    lastSeqRef,
    statusCheckSentAtRef,
    onSessionProcessing,
    onSessionIdle,
    onSessionBackground,
    getSessionActivity,
    onWebSocketReconnect,
    requestLatestMessages,
    sessionStore,
    onSteerOutcome,
    onAdoptRefused,
    onRunInProgress,
    onBackgroundTaskRefused,
  ]);
}
