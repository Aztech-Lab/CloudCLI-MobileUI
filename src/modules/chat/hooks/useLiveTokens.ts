/**
 * [local] The live output-token counts the server publishes as `live_tokens`
 * frames: each session's current turn, and each of its agents by the tool call
 * that launched it. The server side is claude-output-tokens.ts.
 *
 * Module-level and keyed by session, like the side-question store: the
 * realtime handler writes it, and the activity tab, the agent cards and the
 * background-tasks strip each subscribe to the one number they draw, so a
 * frame twice a second re-renders those and nothing else.
 */

import { useCallback, useSyncExternalStore } from 'react';

type Listener = () => void;

type SessionTokens = {
  /** The current turn's count; null before its first token and once it has ended. */
  turn: number | null;
  /** The last count seen for each agent, kept after it ends until its card reads the exact one. */
  agents: ReadonlyMap<string, number>;
};

/** What a `live_tokens` frame carries, unchecked: it comes off the wire. */
export type LiveTokensFrame = {
  turnOutputTokens?: unknown;
  agentOutputTokens?: unknown;
  [field: string]: unknown;
};

const EMPTY: SessionTokens = { turn: null, agents: new Map() };

/** A count off the wire: a non-negative number, or nothing. */
function readCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function readAgentCounts(value: unknown): Array<[string, number]> {
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([toolUseId, raw]) => {
    const count = readCount(raw);
    return count === null ? [] : [[toolUseId, count] as [string, number]];
  });
}

class LiveTokensStore {
  private readonly sessions = new Map<string, SessionTokens>();
  private readonly listeners = new Map<string, Set<Listener>>();

  /**
   * Folds in one frame. The turn's count is replaced; agents are merged, so
   * one that has ended (and left the server's frames) keeps its last count.
   */
  apply(sessionId: string, frame: LiveTokensFrame): void {
    const previous = this.read(sessionId);
    const agentCounts = readAgentCounts(frame.agentOutputTokens);
    const agentsChanged = agentCounts.some(([toolUseId, count]) => previous.agents.get(toolUseId) !== count);
    const turn = readCount(frame.turnOutputTokens);
    if (turn === previous.turn && !agentsChanged) {
      return;
    }
    this.write(sessionId, {
      turn,
      agents: agentsChanged ? new Map([...previous.agents, ...agentCounts]) : previous.agents,
    });
  }

  /** The session's turn has ended: its count goes, so the next turn starts hidden. */
  endTurn(sessionId: string): void {
    const previous = this.read(sessionId);
    if (previous.turn !== null) {
      this.write(sessionId, { ...previous, turn: null });
    }
  }

  turnTokens(sessionId: string): number | null {
    return this.read(sessionId).turn;
  }

  agentTokens(sessionId: string, toolUseId: string): number | null {
    return this.read(sessionId).agents.get(toolUseId) ?? null;
  }

  subscribe(sessionId: string, listener: Listener): () => void {
    const listeners = this.listeners.get(sessionId) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(sessionId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  private read(sessionId: string): SessionTokens {
    return this.sessions.get(sessionId) ?? EMPTY;
  }

  private write(sessionId: string, next: SessionTokens): void {
    this.sessions.set(sessionId, next);
    this.listeners.get(sessionId)?.forEach((listener) => listener());
  }
}

export const liveTokensStore = new LiveTokensStore();

const subscribeToNothing = () => () => {};

/** Subscribes to one number of one session's counts; null without a session. */
function useSessionCount(sessionId: string | null, read: (sessionId: string) => number | null): number | null {
  const subscribe = useCallback(
    (listener: Listener) => (sessionId ? liveTokensStore.subscribe(sessionId, listener) : subscribeToNothing()),
    [sessionId],
  );
  const getSnapshot = () => (sessionId ? read(sessionId) : null);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The session's current turn's output tokens, or null before the first one. */
export function useTurnOutputTokens(sessionId: string | null): number | null {
  return useSessionCount(sessionId, (id) => liveTokensStore.turnTokens(id));
}

/** One agent's output tokens as last streamed, or null when none were. */
export function useAgentOutputTokens(sessionId: string | null, toolUseId: string | undefined): number | null {
  return useSessionCount(sessionId, (id) => (toolUseId ? liveTokensStore.agentTokens(id, toolUseId) : null));
}
