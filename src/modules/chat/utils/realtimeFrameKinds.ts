import type { MessageKind } from '@/shared/types';

/**
 * The live frames that are transcript rows: the only ones the realtime
 * handler stores in a session's slot, and the kinds the message projection
 * renders. A list rather than "everything else": a frame kind the client does
 * not know is never a row. Storing unknown frames by default once put the
 * account-wide `plan_usage` frame, which names no session and has no row id,
 * into the viewed transcript, and its merge threw.
 */
export const TRANSCRIPT_ROW_KINDS = [
  'text',
  'tool_use',
  'tool_result',
  'thinking',
  'error',
  'task_notification',
  'task_status',
] as const satisfies readonly MessageKind[];

export type TranscriptRowKind = (typeof TRANSCRIPT_ROW_KINDS)[number];

/**
 * Frames the gateway and the client add to the provider stream. None is a row.
 */
export const GATEWAY_FRAME_KINDS = [
  'websocket_reconnected',
  'chat_subscribed',
  'chat_steer_accepted',
  'chat_steer_cancelled',
  'protocol_error',
  'side_question',
  'session_upserted',
  'loading_progress',
  'scheduled_messages_changed',
  'plan_usage',
  'connection_pong',
] as const;

/**
 * Every frame kind that is not a row. The handler's control table is a
 * `Record` over this union, so a kind added to `MessageKind` does not compile
 * until it is either listed as a row above or given an owner there.
 */
export type ControlFrameKind = Exclude<MessageKind, TranscriptRowKind> | (typeof GATEWAY_FRAME_KINDS)[number];

const ROW_KINDS: ReadonlySet<string> = new Set(TRANSCRIPT_ROW_KINDS);

export const isTranscriptRowKind = (kind: string): kind is TranscriptRowKind => ROW_KINDS.has(kind);
