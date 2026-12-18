/**
 * Message normalization utilities.
 * Converts NormalizedMessage[] from the session store into ChatMessage[] for the UI.
 */

import type { ChatMessage, LiveTaskStatus, MessageKind, NormalizedMessage, SubagentActivity } from '@/shared/types';
import { formatUsageLimitText } from '@/modules/chat/utils/chatFormatting';

function formatToolResultContent(content: unknown): string {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  const toolUseErrorMatch = /^<tool_use_error>([\s\S]*)<\/tool_use_error>$/.exec(text.trim());
  return toolUseErrorMatch ? toolUseErrorMatch[1] : text;
}

type ParsedTaskNotification = {
  status: string;
  summary: string;
  result: string;
};

type ToolResultSource = NormalizedMessage['toolResult'] | NormalizedMessage | null;

/** The rows besides its own that a message's projection was drawn from. */
type ProjectionSources = {
  /** A tool-use row also depends on a separately received tool-result row. */
  toolResultSource: ToolResultSource;
  /** A live subagent container also depends on the newest row folded into its timeline. */
  subagentActivitySource: NormalizedMessage | null;
  /** A background launch also depends on the newest `task_status` event folded onto it. */
  taskStatusSource: NormalizedMessage | null;
};

const NO_SOURCES: ProjectionSources = { toolResultSource: null, subagentActivitySource: null, taskStatusSource: null };

const SOURCE_KEYS = Object.keys(NO_SOURCES) as Array<keyof ProjectionSources>;

const sameSources = (a: ProjectionSources, b: ProjectionSources): boolean =>
  SOURCE_KEYS.every((key) => a[key] === b[key]);

type CachedMessageProjection = { sources: ProjectionSources; messages: ChatMessage[] };

// Normalized messages are immutable store records. Reuse the UI objects made
// from records that survived a store update so memoized message rows can skip
// work while only the active streaming record changes. Weak keys let entries
// disappear automatically after their source records are no longer retained.
const projectionCache = new WeakMap<NormalizedMessage, CachedMessageProjection>();

/**
 * Parses a background-agent `<task-notification>` block.
 *
 * The harness injects these as user-role messages when a background task stops.
 * Newer notifications carry extra fields (`<tool-use-id>`, `<note>`, `<usage>`,
 * and a `<result>` markdown payload) that the previous single-shot regex could
 * not match, so the whole raw XML block leaked through as plain user text.
 * Fields are extracted independently so the block renders as an assistant
 * notification plus, when present, the agent's markdown result.
 */
function parseTaskNotification(content: string): ParsedTaskNotification | null {
  if (!content.trimStart().startsWith('<task-notification>')) {
    return null;
  }

  const statusMatch = /<status>([\s\S]*?)<\/status>/.exec(content);
  const summaryMatch = /<summary>([\s\S]*?)<\/summary>/.exec(content);

  let result = '';
  const resultOpen = content.indexOf('<result>');
  if (resultOpen !== -1) {
    const afterOpen = content.slice(resultOpen + '<result>'.length);
    const closeIndex = afterOpen.indexOf('</result>');
    result =
      closeIndex === -1
        ? afterOpen.replace(/<\/task-notification>\s*$/, '').trim()
        : afterOpen.slice(0, closeIndex).trim();
  }

  return {
    status: statusMatch?.[1]?.trim() || 'completed',
    summary: summaryMatch?.[1]?.trim() || 'Background task finished',
    result,
  };
}

/** The CLI acknowledges a compaction in the stream with the bare word. */
const COMPACTION_NOTICE = /^Compacted\.?$/;

/**
 * Draws a compaction as one row, whichever order its parts arrive in.
 *
 * A compaction reaches the client as three separate rows: the boundary (which
 * carries the numbers), the summary it produced (flagged `isCompactSummary`),
 * and the CLI's own one-word acknowledgement. On disk the boundary comes first;
 * live, the summary does. Either way the reader wants one row — the numbers,
 * with the summary folded into it.
 *
 * Returns true when the row was handled here and the caller should move on.
 */
function appendCompactionRow(
  msg: NormalizedMessage,
  converted: ChatMessage[],
  sharedMetadata: Partial<ChatMessage>,
  state: { hasCompactionRow: boolean; foldedSummaries: Set<string> },
): boolean {
  const content = msg.content || '';
  const text = content.trim();

  // The second copy of a summary already folded into a row above.
  if (text && state.foldedSummaries.has(text)) {
    return true;
  }

  // The acknowledgement, but only where a real compaction row exists to replace
  // it: against a server that reports none it is the only trace there is.
  if (
    state.hasCompactionRow
    && msg.kind === 'text'
    && msg.role === 'assistant'
    && COMPACTION_NOTICE.test(text)
  ) {
    return true;
  }

  if (msg.isCompactSummary) {
    state.foldedSummaries.add(text);

    // The unflagged copy is wherever the stream put it, not necessarily the row
    // directly above, so it is searched for — newest first, ordinary rows only.
    for (let index = converted.length - 1; index >= 0; index -= 1) {
      const row = converted[index];
      // Assistant rows only: a user who pastes the same text is not a duplicate.
      if (row.type === 'assistant' && !row.compact && (row.content || '').trim() === text) {
        converted.splice(index, 1);
        break;
      }
    }

    const previous = converted[converted.length - 1];
    if (previous?.compact && !previous.compactSummary) {
      // Replaced rather than mutated: that row can be one the projection cache
      // handed back, which is shared across renders, and a memoized row that
      // keeps its identity while its content changes does not redraw.
      converted[converted.length - 1] = { ...previous, compactSummary: content };
      return true;
    }

    // A summary with no boundary of its own — a session compacted before the
    // CLI recorded boundaries — still gets a row to fold into.
    converted.push({
      type: 'assistant',
      content: '',
      timestamp: msg.timestamp,
      ...sharedMetadata,
      compact: { phase: 'done' },
      compactSummary: content,
    });
    return true;
  }

  if (!msg.compact) {
    return false;
  }

  // This row supersedes the one directly above it in two cases, and only when it
  // is directly above — a compaction further back belongs to itself:
  //
  //   - a `running` row, now that the compaction has finished or failed;
  //   - the summary-only row a summary makes when it arrives before its
  //     boundary, which is the live order. Its summary comes along, since this
  //     row says what that one could not.
  const previous = converted[converted.length - 1];
  const supersedes = Boolean(previous?.compact)
    && (previous.compact?.phase === 'running' || !previous.content);
  const summary = supersedes ? previous.compactSummary : undefined;
  if (supersedes) {
    converted.pop();
  }

  converted.push({
    type: 'assistant',
    content,
    timestamp: msg.timestamp,
    ...sharedMetadata,
    compactSummary: summary,
  });
  return true;
}

/**
 * Merges one live `task_status` event into the task map.
 *
 * Events arrive in order, so each one overwrites what it knows and keeps the
 * rest: a `progress` event carries usage but not the workflow name the
 * `started` event announced. `updated` names only the task id, so the id is
 * remembered from the first event that paired it with its tool call; an event
 * that cannot be tied to a call — an ambient task — has no card and is dropped.
 */
function foldTaskStatus(msg: NormalizedMessage, index: SessionIndex): void {
  const { liveTasksByToolUseId, toolUseIdByTaskId, lastTaskSourceByToolUseId } = index;
  if (msg.taskId && msg.toolUseId) {
    toolUseIdByTaskId.set(msg.taskId, msg.toolUseId);
  }
  const toolUseId = msg.toolUseId ?? (msg.taskId ? toolUseIdByTaskId.get(msg.taskId) : undefined);
  if (!toolUseId) {
    return;
  }

  const previous = liveTasksByToolUseId.get(toolUseId);
  const settled = msg.status === 'completed' || msg.status === 'failed' || msg.status === 'stopped'
    ? msg.status
    : null;
  // A workflow's first progress events report on no agents yet; an empty list
  // must not wipe the last one that named them.
  const agents = msg.agents?.length ? msg.agents : previous?.agents;
  liveTasksByToolUseId.set(toolUseId, {
    // A settled status is final. Short of one, `started` and `progress` mean
    // the task is running, while an `updated` patch that does not change the
    // status (an end time, say) leaves it where it was.
    status: settled ?? (msg.event === 'started' || msg.event === 'progress' ? 'running' : previous?.status ?? 'running'),
    taskId: msg.taskId ?? previous?.taskId,
    taskType: msg.taskType ?? previous?.taskType,
    workflowName: msg.workflowName ?? previous?.workflowName,
    description: msg.description ?? previous?.description,
    summary: msg.summary ?? previous?.summary,
    usage: msg.usage ?? previous?.usage,
    ...(agents ? { agents } : {}),
  });
  lastTaskSourceByToolUseId.set(toolUseId, msg);
}

/**
 * What the first pass learns about the loaded rows, read by the second.
 *
 * A running subagent's rows stream in stamped with `parentToolUseId`; rendered
 * top-level they read as the session's own tool calls, only to jump inside the
 * container on the next history load, which ships the same timeline as
 * `subagentTools`. So they are folded into their spawning call's timeline here.
 */
type SessionIndex = {
  /** Tool results by the call they answer, for attachment to its card. */
  toolResultMap: Map<string, NormalizedMessage>;
  /**
   * [local] The newest row of each tool call. A provider that reports a call
   * again under the same id as it progresses (Codex: a command's start and
   * end, a subagent's card as its status changes) means one card, not one
   * per report.
   */
  latestToolUseById: Map<string, NormalizedMessage>;
  liveSubagentActivity: Map<string, SubagentActivity[]>;
  liveSubagentToolsById: Map<string, SubagentActivity>;
  /** Newest folded row per container, so its cached projection knows to rebuild. */
  lastSubagentSourceByParent: Map<string, NormalizedMessage>;
  /**
   * The latest live word on each background task, keyed by the tool call that
   * launched it. Built here, beside the subagent fold, because both answer the
   * same question — what has this call's work done since it launched — from
   * rows the store keeps at top level.
   */
  liveTasksByToolUseId: Map<string, LiveTaskStatus>;
  /** `task_updated` names only the task; the start event says which call that is. */
  toolUseIdByTaskId: Map<string, string>;
  /** Newest event folded per launch, so its cached projection knows to rebuild. */
  lastTaskSourceByToolUseId: Map<string, NormalizedMessage>;
};

function pushSubagentActivity(index: SessionIndex, parentId: string, msg: NormalizedMessage, entry: SubagentActivity): void {
  const activity = index.liveSubagentActivity.get(parentId) ?? [];
  index.liveSubagentActivity.set(parentId, activity);
  activity.push(entry);
  index.lastSubagentSourceByParent.set(parentId, msg);
}

type SubagentFold = (msg: NormalizedMessage, parentId: string, index: SessionIndex) => void;

/**
 * How a live subagent row joins its container's timeline. Assistant prose and
 * reasoning only, matching the timeline the server builds from the subagent's
 * transcript — user-role rows there are tool results and the echoed task
 * prompt. Other kinds stay out of the timeline.
 */
const SUBAGENT_FOLDS = new Map<MessageKind, SubagentFold>([
  ['tool_use', (msg, parentId, index) => {
    const tool: SubagentActivity = {
      kind: 'tool',
      toolId: msg.toolId,
      toolName: msg.toolName || 'Tool',
      toolInput: msg.toolInput,
      timestamp: msg.timestamp,
    };
    if (msg.toolId) {
      index.liveSubagentToolsById.set(msg.toolId, tool);
    }
    pushSubagentActivity(index, parentId, msg, tool);
  }],
  ['tool_result', (msg, parentId, index) => {
    const tool = msg.toolId ? index.liveSubagentToolsById.get(msg.toolId) : undefined;
    if (!tool) {
      return;
    }
    tool.toolResult = {
      content: formatToolResultContent(msg.content ?? ''),
      isError: Boolean(msg.isError),
    };
    index.lastSubagentSourceByParent.set(parentId, msg);
  }],
  ['text', (msg, parentId, index) => {
    if (msg.role === 'assistant' && msg.content?.trim()) {
      pushSubagentActivity(index, parentId, msg, { kind: 'text', content: msg.content, timestamp: msg.timestamp });
    }
  }],
  ['thinking', (msg, parentId, index) => {
    if (msg.content?.trim()) {
      pushSubagentActivity(index, parentId, msg, { kind: 'thinking', content: msg.content, timestamp: msg.timestamp });
    }
  }],
]);

/** What the session's own rows add to the index; other kinds add nothing. */
const SESSION_FOLDS = new Map<MessageKind, (msg: NormalizedMessage, index: SessionIndex) => void>([
  ['tool_use', (msg, index) => {
    if (msg.toolId) {
      index.latestToolUseById.set(msg.toolId, msg);
    }
  }],
  ['tool_result', (msg, index) => {
    if (!msg.toolId) {
      return;
    }
    index.toolResultMap.set(msg.toolId, msg);
    // A launch acknowledgement names its task, so an `updated` event for a
    // task launched before this page loaded — which carries no tool-use id
    // and follows no `started` event here — still finds its call.
    const launchedTaskId = msg.toolUseResult?.taskId;
    if (launchedTaskId) {
      index.toolUseIdByTaskId.set(launchedTaskId, msg.toolId);
    }
  }],
]);

/** First pass: index tool results and fold live subagent rows and task events. */
function indexSession(messages: NormalizedMessage[]): SessionIndex {
  const index: SessionIndex = {
    toolResultMap: new Map(),
    latestToolUseById: new Map(),
    liveSubagentActivity: new Map(),
    liveSubagentToolsById: new Map(),
    lastSubagentSourceByParent: new Map(),
    liveTasksByToolUseId: new Map(),
    toolUseIdByTaskId: new Map(),
    lastTaskSourceByToolUseId: new Map(),
  };
  for (const msg of messages) {
    // A task event lands on its launch wherever the event itself sits.
    if (msg.kind === 'task_status') {
      foldTaskStatus(msg, index);
    } else if (msg.parentToolUseId) {
      SUBAGENT_FOLDS.get(msg.kind)?.(msg, msg.parentToolUseId, index);
    } else {
      SESSION_FOLDS.get(msg.kind)?.(msg, index);
    }
  }
  return index;
}

/**
 * [local] One card per tool call: where it first appeared, with what was last
 * reported about it. Null for a later report of a call already drawn.
 */
function latestReport(msg: NormalizedMessage, index: SessionIndex, drawnToolUseIds: Set<string>): NormalizedMessage | null {
  if (msg.kind !== 'tool_use' || !msg.toolId) {
    return msg;
  }
  if (drawnToolUseIds.has(msg.toolId)) {
    return null;
  }
  drawnToolUseIds.add(msg.toolId);
  return index.latestToolUseById.get(msg.toolId) ?? msg;
}

function sourcesOf(msg: NormalizedMessage, index: SessionIndex): ProjectionSources {
  if (msg.kind !== 'tool_use') {
    return NO_SOURCES;
  }
  const { toolId } = msg;
  return {
    toolResultSource: msg.toolResult || (toolId ? index.toolResultMap.get(toolId) : null) || null,
    subagentActivitySource: toolId ? index.lastSubagentSourceByParent.get(toolId) ?? null : null,
    taskStatusSource: toolId ? index.lastTaskSourceByToolUseId.get(toolId) ?? null : null,
  };
}

function sharedMetadataOf(msg: NormalizedMessage) {
  return {
    displayText: msg.displayText,
    commandName: msg.commandName,
    commandMessage: msg.commandMessage,
    commandArgs: msg.commandArgs,
    isLocalCommand: msg.isLocalCommand,
    isLocalCommandStdout: msg.isLocalCommandStdout,
    isCompactSummary: msg.isCompactSummary,
    // Carried through so a rendered user bubble can address its own
    // transcript row when the user edits or forks from it.
    transcriptAnchorId: msg.transcriptAnchorId,
    compact: msg.compact,
    contextCleared: msg.contextCleared,
    // Set by the provider only on an assistant reply, and only when it knows
    // which model produced it, so every other row simply carries undefined.
    model: msg.model,
  };
}

type RowContext = {
  shared: ReturnType<typeof sharedMetadataOf>;
  sources: ProjectionSources;
  index: SessionIndex;
};

type RowBuilder = (msg: NormalizedMessage, context: RowContext) => ChatMessage[];

const nonEmpty = <T>(list: T[] | undefined): T[] | undefined =>
  (Array.isArray(list) && list.length > 0 ? list : undefined);

const textRows: RowBuilder = (msg, { shared }) => {
  const content = msg.content || '';
  const images = nonEmpty(msg.images);
  const files = nonEmpty(msg.files);
  if (!content.trim() && !images && !files) {
    return [];
  }
  if (msg.role !== 'user') {
    return [{
      type: 'assistant',
      content: formatUsageLimitText(content),
      timestamp: msg.timestamp,
      memoryCitations: msg.memoryCitations,
      ...shared,
    }];
  }

  const taskNotif = parseTaskNotification(content);
  if (!taskNotif) {
    return [{
      type: 'user',
      content,
      timestamp: msg.timestamp,
      images,
      files,
      // [local] Lets the bubble land the flight its send launched.
      rowId: msg.id,
      ...shared,
    }];
  }
  const notice: ChatMessage = {
    type: 'assistant',
    content: taskNotif.summary,
    timestamp: msg.timestamp,
    isTaskNotification: true,
    taskNotificationStatus: taskNotif.status,
    ...shared,
  };
  // Render the agent's result as a normal assistant message so its markdown
  // displays correctly instead of leaking raw XML.
  return taskNotif.result
    ? [notice, { type: 'assistant', content: formatUsageLimitText(taskNotif.result), timestamp: msg.timestamp, ...shared }]
    : [notice];
};

const toolUseRows: RowBuilder = (msg, { shared, sources, index }) => {
  const tr = sources.toolResultSource;
  // A row is a subagent container when the backend attached agent
  // metadata to it. Both providers normalize to that, so no provider or
  // tool-name special-casing is needed here; the name check only covers
  // a live spawn whose metadata has not been indexed yet.
  const isSubagentContainer = Boolean(msg.subagent)
    || msg.toolName === 'Task'
    || msg.toolName === 'Agent';

  // `images` sits on an attached result and on a live result row alike (docs/fork/TOOL_IMAGES.md).
  const toolResult = tr
    ? {
        content: formatToolResultContent(tr.content),
        isError: Boolean(tr.isError),
        toolUseResult: tr.toolUseResult,
        ...(tr.images?.length ? { images: tr.images } : {}),
      }
    : null;

  // The server-indexed timeline arrives on a history load; the live fold
  // covers the run in progress. A mid-run refresh can attach a partial
  // server timeline while newer live rows keep streaming, so the longer
  // list is the fresher one.
  const serverActivity = Array.isArray(msg.subagentTools) ? msg.subagentTools : undefined;
  const liveActivity = msg.toolId ? index.liveSubagentActivity.get(msg.toolId) : undefined;
  const subagentActivity = liveActivity && liveActivity.length > (serverActivity?.length ?? 0)
    ? liveActivity
    : serverActivity;

  return [{
    type: 'assistant',
    content: '',
    timestamp: msg.timestamp,
    isToolUse: true,
    toolName: msg.toolName,
    toolInput: typeof msg.toolInput === 'string' ? msg.toolInput : JSON.stringify(msg.toolInput ?? '', null, 2),
    toolId: msg.toolId,
    toolResult,
    toolStatus: typeof msg.status === 'string' ? msg.status : undefined,
    isSubagentContainer,
    subagent: msg.subagent,
    subagentActivity,
    workflow: msg.workflow,
    taskStatus: msg.toolId ? index.liveTasksByToolUseId.get(msg.toolId) : undefined,
    memoryCitations: msg.memoryCitations,
    ...shared,
  }];
};

/**
 * A tool result is drawn on the call it answers. One with a toolId but no
 * matching tool_use in the loaded set is almost always a tool_use/tool_result
 * pair split across a pagination boundary (older page not loaded yet).
 * Rendering its raw content here produces an unstyled dump that "fixes itself"
 * once the older page loads; skip it and let it attach to its tool_use when
 * that arrives. Only a result with no toolId at all is drawn on its own.
 */
const unpairedToolResultRows: RowBuilder = (msg, { shared }) => {
  if (msg.toolId) {
    return [];
  }
  const content = formatToolResultContent(msg.content || '');
  return content.trim()
    ? [{ type: msg.isError ? 'error' : 'assistant', content, timestamp: msg.timestamp, toolId: msg.toolId, ...shared }]
    : [];
};

/**
 * The rows each kind draws. A kind with no entry draws nothing: stream_end,
 * complete, status, permission_* and session_created are control events
 * handled by useChatRealtimeHandlers, and task_status was folded onto its
 * launching tool call in the first pass.
 */
const ROW_BUILDERS = new Map<MessageKind, RowBuilder>([
  ['text', textRows],
  ['tool_use', toolUseRows],
  ['tool_result', unpairedToolResultRows],
  ['thinking', (msg, { shared }) => (msg.content?.trim()
    ? [{ type: 'assistant', content: msg.content, timestamp: msg.timestamp, isThinking: true, ...shared }]
    : [])],
  ['error', (msg, { shared }) => [{
    type: 'error',
    content: msg.content || 'Unknown error',
    errorCode: msg.errorCode,
    errorParams: msg.errorParams,
    timestamp: msg.timestamp,
    ...shared,
  }]],
  ['task_notification', (msg, { shared }) => [{
    type: 'assistant',
    content: msg.summary || 'Background task update',
    timestamp: msg.timestamp,
    isTaskNotification: true,
    taskNotificationStatus: msg.status || 'completed',
    // [local] Translated where the client knows the code.
    ...(msg.notice ? { taskNotificationNotice: msg.notice } : {}),
    ...shared,
  }]],
  ['stream_delta', (msg, { shared }) => (msg.content
    ? [{ type: 'assistant', content: msg.content, timestamp: msg.timestamp, isStreaming: true, ...shared }]
    : [])],
]);

/**
 * Convert NormalizedMessage[] from the session store into ChatMessage[]
 * that the existing UI components expect.
 *
 * Truly internal/system content is already filtered server-side. Some Claude
 * transcript artifacts such as local slash commands and compact summaries are
 * intentionally preserved and annotated so they can render like normal chat.
 */
export function normalizedToChatMessages(messages: NormalizedMessage[]): ChatMessage[] {
  const index = indexSession(messages);
  const compaction = {
    // Whether any row describes a compaction at all. Used only to suppress the
    // CLI's own one-word acknowledgement, which says strictly less than the row
    // beside it — but is all there is when no such row exists.
    hasCompactionRow: messages.some((msg) => msg.compact),
    // Summary text already folded into a compaction row: the CLI writes the
    // summary twice, once as the flagged row that carries it into the next turn
    // and once into the live stream, and only one copy is flagged.
    foldedSummaries: new Set<string>(),
  };
  /** [local] Tool calls already drawn: a repeated report of one is not drawn again. */
  const drawnToolUseIds = new Set<string>();
  const converted: ChatMessage[] = [];

  // Subagent rows were folded into their container's timeline above.
  for (const listedMsg of messages.filter((msg) => !msg.parentToolUseId)) {
    const msg = latestReport(listedMsg, index, drawnToolUseIds);
    if (!msg) {
      continue;
    }

    // A tool-use projection must be rebuilt when a matching result arrives,
    // even though the original tool-use record itself is unchanged. The same
    // holds for a subagent container when its live timeline grows, and for a
    // background launch when a newer task event lands on it.
    const sources = sourcesOf(msg, index);
    const cachedProjection = projectionCache.get(msg);
    if (cachedProjection && sameSources(cachedProjection.sources, sources)) {
      converted.push(...cachedProjection.messages);
      continue;
    }

    const shared = sharedMetadataOf(msg);
    if (appendCompactionRow(msg, converted, shared, compaction)) {
      continue;
    }

    const rows = ROW_BUILDERS.get(msg.kind)?.(msg, { shared, sources, index }) ?? [];
    converted.push(...rows);
    // One source record can produce zero, one, or two UI messages (task
    // notifications with a result produce two), so cache the whole slice.
    projectionCache.set(msg, { sources, messages: rows });
  }

  return converted;
}
