import type { TFunction } from 'i18next';

import type { LiveTaskStatus, SubagentInfo } from '@/shared/types';
import { useTranscriptSessionId } from '@/modules/chat/context/TranscriptSessionContext';
import { useElapsedSeconds } from '@/modules/chat/hooks/useElapsedSeconds';
import { useAgentOutputTokens } from '@/modules/chat/hooks/useLiveTokens';
import { formatElapsed, formatOutputTokens } from '@/modules/chat/utils/liveMetrics';

/**
 * [local] A spawned agent's time and output tokens, as its card and its row in
 * the background-tasks strip show them ("1m 12s · ↓ 2.3k").
 * See docs/fork/LIVE_TOKENS.md.
 *
 * Time: while it runs, counted up from its launch row; once it has ended, the
 * duration its transcript (a history load) or its task notification (live)
 * reports. Tokens: while it runs, the count the server streams, which is an
 * estimate; once it has ended, its transcript's exact count.
 */

export type AgentMetricsSource = {
  /** The launching tool call, which the streamed counts are keyed by. */
  toolId?: string;
  /** When the launch row was written. */
  launchedAt?: string | number | Date;
  running: boolean;
  subagent?: SubagentInfo;
  taskStatus?: LiveTaskStatus;
};

export type AgentMetrics = {
  /** Null when there is no time to show: a finished agent that reported none. */
  elapsedSeconds: number | null;
  outputTokens: number | null;
};

/** Streamed while it runs, the transcript's exact count once it has ended; whichever exists when the other does not. */
export function pickAgentOutputTokens(running: boolean, streamed: number | null, transcript: number | undefined): number | null {
  return running ? streamed ?? transcript ?? null : transcript ?? streamed ?? null;
}

/** The finished agent's duration in whole seconds: the transcript's, else the task notification's. */
export function pickAgentDurationSeconds(subagent: SubagentInfo | undefined, taskStatus: LiveTaskStatus | undefined): number | null {
  const durationMs = subagent?.durationMs ?? taskStatus?.usage?.durationMs;
  return durationMs === undefined ? null : Math.floor(durationMs / 1000);
}

/** "1m 12s · ↓ 2.3k", leaving out what is unknown (and a count of nothing); empty when both are. */
export function describeAgentMetrics({ elapsedSeconds, outputTokens }: AgentMetrics, t: TFunction): string {
  return [
    elapsedSeconds === null ? '' : formatElapsed(elapsedSeconds, t),
    outputTokens ? formatOutputTokens(outputTokens) : '',
  ].filter(Boolean).join(' · ');
}

function readTime(value: string | number | Date | undefined): number | null {
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : value;
  return typeof time === 'number' && Number.isFinite(time) ? time : null;
}

export function useAgentMetrics({ toolId, launchedAt, running, subagent, taskStatus }: AgentMetricsSource): AgentMetrics {
  const streamed = useAgentOutputTokens(useTranscriptSessionId(), toolId);
  const launchedAtMs = running ? readTime(launchedAt) : null;
  const runningSeconds = useElapsedSeconds(launchedAtMs);
  return {
    elapsedSeconds: running
      ? (launchedAtMs === null ? null : runningSeconds)
      : pickAgentDurationSeconds(subagent, taskStatus),
    outputTokens: pickAgentOutputTokens(running, streamed, subagent?.outputTokens),
  };
}
