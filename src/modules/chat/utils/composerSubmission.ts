import type { BackgroundTaskSummary, ChatAttachment, ChatMessage, Project, QueuedDraft, QueuedSendOptions, SlashCommand } from '@/shared/types';

/**
 * The composer's send, as pure decisions. `submitMessage` in useChatComposerState runs one
 * submit through named stages, in this order: side question (`/btw`), a turn already running
 * (re-queue, steer or queue), slash command, attachment upload, session allocation for a new
 * chat, the background-work question, then the send and the composer cleanup. Each stage either
 * handles the submit and ends it, or passes it on. What each stage decides lives here, so it can
 * be tested without React; what it does lives in the hook.
 */

/** How a submit was asked for, beyond the text itself. */
export type SubmitOptions = {
  /**
   * Send the text as a chat message even when it starts with "/" (or is
   * "help"). Set only for the re-submit of a custom command's expanded body:
   * like the Claude Code CLI, that body is never read as a command again, so a
   * body that opens with its own or another command's name cannot loop or
   * run that command instead of being sent.
   */
  skipCommandInterception?: boolean;
  /**
   * The send menu already answered the background-work question before
   * `submitMessage` runs, so the dialog that would ask it again never opens.
   */
  presetBackgroundChoice?: 'queue' | 'send';
  /**
   * The send menu's Steer row: while a turn runs, send the message into it
   * (read at the agent's next tool call) instead of queueing it for after.
   * Falls through to the ordinary send when no turn is running any more.
   * [local] Also what a plain send does during a turn, unless the send menu's
   * Queue was chosen (`presetBackgroundChoice: 'queue'`).
   */
  steerIntoTurn?: boolean;
  /** [local] "Send now": the steered message is read at once, not at the next tool call. */
  urgent?: boolean;
  /**
   * [local] Asks the background-work question again for a message the server
   * could not add to the session's running process (`ADOPT_UNAVAILABLE`). The
   * message is back in the composer; these are its files (already uploaded)
   * and the session's tasks. The dialog always opens, and its "send" no
   * longer asks to join the process, so it stops the work as it says.
   */
  retryWithoutAdopting?: { attachments: File[]; uploadedAttachments: unknown[]; tasks: BackgroundTaskSummary[] };
};

/**
 * One submit, read once when it starts. Every stage reads the message from here, never from the
 * composer, which can change (or show another chat) while uploads and session allocation run.
 */
export type Submission = {
  content: string;
  /** Browser files; they leave the composer when the message does. */
  attachments: File[];
  /** Descriptors uploaded before this submit (a queued draft, a retried message); empty otherwise. */
  uploadedAttachments: unknown[];
  /** The queued draft being dispatched, when this submit is one. */
  queued: QueuedDraft | undefined;
  options: SubmitOptions;
  /**
   * [local] A message the server refused to add to the running process,
   * asked about again: it is back in the composer, with its files.
   */
  adoptRetry: SubmitOptions['retryWithoutAdopting'];
  /**
   * The chat this send belongs to: the upload and session allocation can outlast a chat switch,
   * and the cleanup at the end must not empty whichever chat is open by then.
   */
  scope: string | null;
  /** The New Session trigger the send started under, reported with a session it allocates. */
  newSessionTrigger: number | undefined;
  project: Project;
};

/** A submission ready to go out as a turn: its files uploaded, its session known, its options built. */
export type ReadySend = Submission & {
  sessionId: string;
  /** Descriptors of every file the message carries. */
  uploaded: unknown[];
  sendOptions: QueuedSendOptions;
};

/** What the composer holds when a submit starts. */
export type ComposerSnapshot = {
  text: string;
  files: File[];
  scope: string | null;
  newSessionTrigger: number | undefined;
  project: Project | null;
};

/** A submit's message, or null when there is nothing to send (no text, no files) or no project to send it in. */
export function readSubmission(
  composer: ComposerSnapshot,
  queued: QueuedDraft | undefined,
  options: SubmitOptions = {},
): Submission | null {
  const adoptRetry = options.retryWithoutAdopting;
  const content = queued?.content ?? composer.text;
  const attachments = queued?.attachments ?? adoptRetry?.attachments ?? composer.files;
  const uploadedAttachments = queued?.uploadedAttachments ?? adoptRetry?.uploadedAttachments ?? [];
  const empty = !content.trim() && attachments.length === 0 && uploadedAttachments.length === 0;
  if (empty || !composer.project) {
    return null;
  }
  return {
    content,
    attachments,
    uploadedAttachments,
    queued,
    options,
    adoptRetry,
    scope: composer.scope,
    newSessionTrigger: composer.newSessionTrigger,
    project: composer.project,
  };
}

/** Whether the text is a slash command: a turn of its own, never read mid-turn or joined to a running process. */
export const isSlashCommandText = (content: string): boolean => content.trimStart().startsWith('/');

/**
 * [local] Whether a message can join the session's running process, so its background work
 * keeps running: the provider can, and the message is a plain one. An edit rewinds the
 * conversation and a slash command is a turn of its own; both still replace the process.
 */
export const canJoinRunningProcess = (supportsBackgroundAdoption: boolean, editing: boolean, content: string): boolean => (
  supportsBackgroundAdoption && !editing && !isSlashCommandText(content)
);

/**
 * The question of a `/btw <question>` submit, or null for any other. `/btw` never becomes a
 * turn, in any state, including a brand-new chat with no session yet (the ask then refuses it
 * with an error rather than the raw text going out as a turn). A queued re-dispatch never
 * carries the prefix, and a custom command's expanded body is never read as a command.
 */
export function sideQuestionOf(submission: Submission): string | null {
  if (submission.queued || submission.options.skipCommandInterception) {
    return null;
  }
  const match = submission.content.trim().match(/^\/btw(?:\s+([\s\S]*))?$/i);
  return match ? match[1] ?? '' : null;
}

/**
 * Whether a message submitted while a turn runs goes into that turn (`chat.steer`) rather than
 * waiting in the queue: the send menu asked for it and the provider can take it. A slash
 * command is a turn of its own, so it always waits in the queue. [local] A plain send steers
 * too, as Enter does while the official client is working; only the send menu's Queue waits for
 * the turn to end. An edit replaces a turn, so it is never steered.
 */
export function steersIntoTurn(
  submission: Submission,
  composer: { supportsSteering: boolean; sessionKey: string | null; editing: boolean },
): boolean {
  const wantsSteer = submission.options.steerIntoTurn ?? submission.options.presetBackgroundChoice !== 'queue';
  return wantsSteer
    && composer.supportsSteering
    && Boolean(composer.sessionKey)
    && !composer.editing
    && !isSlashCommandText(submission.content);
}

const BUILTIN_HELP: SlashCommand = {
  name: '/help',
  description: 'Show help documentation for Claude Code',
  namespace: 'builtin',
  metadata: { type: 'builtin' },
};

/**
 * The command a submit runs instead of being sent, with the input it runs on; null when the
 * message is sent. A command is recognised only when "/" is the first character, and exact
 * "help" is an alias for /help for users who expect CLI-style help. Skills are sent as messages.
 */
export function matchSlashCommand(
  submission: Submission,
  commands: readonly SlashCommand[],
): { command: SlashCommand; input: string } | null {
  const commandInput = submission.content.trimEnd();
  const isHelpAlias = commandInput.trim().toLowerCase() === 'help';
  if (submission.options.skipCommandInterception || !(commandInput.startsWith('/') || isHelpAlias)) {
    return null;
  }
  // The name ends at the first whitespace of any kind, so "/cmd" followed
  // by a line break still runs /cmd (the Claude Code CLI splits the same way).
  const firstWhitespace = commandInput.search(/\s/);
  const commandName = isHelpAlias
    ? '/help'
    : firstWhitespace > 0 ? commandInput.slice(0, firstWhitespace) : commandInput;
  const command = commands.find((candidate) => candidate.name === commandName)
    ?? (commandName === '/help' ? BUILTIN_HELP : undefined);
  return command && command.type !== 'skill'
    ? { command, input: isHelpAlias ? '/help' : commandInput }
    : null;
}

/**
 * The session id a createSession response carries (null without one) and the name to label it
 * with. A blank server name would leave the session unlabeled, so the local summary stays the
 * fallback unless a real name comes back.
 */
export function createdSessionOf(
  body: { data?: { sessionId?: unknown; sessionName?: unknown } } | null | undefined,
  fallbackName: string | null,
): { sessionId: string | null; sessionName: string | null } {
  const returnedName = typeof body?.data?.sessionName === 'string' ? body.data.sessionName.trim() : '';
  return {
    sessionId: (body?.data?.sessionId as string | undefined) || null,
    sessionName: returnedName || fallbackName,
  };
}

export const isImageAttachment = (attachment: ChatAttachment) => {
  if (attachment.mimeType?.startsWith('image/')) return true;
  return /\.(gif|jpe?g|png|svg|webp)$/i.test(attachment.path || attachment.name || '');
};

/** The optimistic transcript row of a sent message, keyed by `rowId`. */
export function userEchoOf(
  content: string,
  uploadedAttachments: unknown[],
  editingAnchorId: string | null,
  rowId: string,
): ChatMessage {
  const attachmentRecords = uploadedAttachments as ChatAttachment[];
  return {
    type: 'user',
    content,
    images: attachmentRecords.filter(isImageAttachment),
    files: attachmentRecords.filter((attachment) => !isImageAttachment(attachment)),
    timestamp: new Date(),
    // Tags this echo as the replacement, so the truncation the server
    // broadcasts a moment later cuts the turns being replaced without
    // taking the message the user just sent with them.
    ...(editingAnchorId ? { replacesAnchorId: editingAnchorId } : {}),
    rowId,
  };
}

/**
 * [local] What a send tells the server about the session's running process:
 * the id a refusal names it by, and whether it asks to join the process
 * (`adoptHeld: true`) or the user agreed it may stop the process's background
 * work (`adoptHeld: false`). The server tries to join the process either way;
 * only `false` lets a refused send replace it. The id is also what the echo
 * of a joined send is matched by. A send without an id (an edit, or a server
 * without adoption) says nothing about the process: its frame is as it was.
 */
export function runningProcessOptions(messageId: string | null, joins: boolean, stopsWork: boolean) {
  const adoption = joins ? { adoptHeld: true } : stopsWork ? { adoptHeld: false } : {};
  return messageId ? { ...adoption, messageId } : {};
}

/**
 * The websocket frame of a send. One message shape for every provider: the backend resolves the
 * provider, project path, and provider-native resume id from the session row; `options` only
 * carries composer-level preferences.
 */
export function sendFrameOf(send: {
  sessionId: string;
  content: string;
  editingAnchorId: string | null;
  sendOptions: QueuedSendOptions;
  uploadedAttachments: unknown[];
  process: { messageId: string | null; joins: boolean; stopsWork: boolean };
}) {
  return {
    // Replacing an already-sent message is its own frame: it changes the
    // shape of the conversation, so it gets validated separately and can
    // report why it was refused.
    type: send.editingAnchorId ? 'chat.edit-send' : 'chat.send',
    sessionId: send.sessionId,
    ...(send.editingAnchorId ? { anchorId: send.editingAnchorId } : {}),
    content: send.content,
    options: {
      ...send.sendOptions,
      attachments: send.uploadedAttachments,
      // [local] See runningProcessOptions.
      ...runningProcessOptions(send.process.messageId, send.process.joins, send.process.stopsWork),
    },
  };
}

/**
 * [local] A send the server may refuse rather than stop the session's
 * background work. Kept until the server can no longer refuse it, so a
 * refusal can take the message back.
 */
export type PendingAdoptedSend = {
  sessionKey: string;
  content: string;
  /** Browser files kept so the message can go back into the composer intact. */
  attachments: File[];
  /** Their uploaded descriptors, reused if the message is sent again. */
  uploadedAttachments: unknown[];
  /** Id of the message's optimistic transcript row, withdrawn on a refusal. */
  rowId: string;
  /** The session's background tasks when it was sent, to put the session back to them. */
  tasks: BackgroundTaskSummary[];
  sentAt: number;
};

// [local] A refusal arrives within seconds of the send (the server answers
// before the message becomes a turn); older records only take up memory.
export const PENDING_ADOPT_TTL_MS = 10 * 60 * 1000;

/** [local] Records a send the server may refuse, dropping records too old to be refused any more. */
export function rememberAdoptedSend(
  pending: Map<string, PendingAdoptedSend>,
  messageId: string,
  send: PendingAdoptedSend,
): void {
  for (const [id, earlier] of pending) {
    if (send.sentAt - earlier.sentAt > PENDING_ADOPT_TTL_MS) {
      pending.delete(id);
    }
  }
  pending.set(messageId, send);
}
