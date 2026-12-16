// What the chat client reads off a tool's structured result (`toolUseResult`), and the pure
// function that keeps exactly that. The server applies it before a row is sent, live or from
// history; the client types its reads with ToolUseResultSummary. See
// docs/fork/TOOL_RESULT_PAYLOAD.md.
//
// A provider records the tool's whole structured output: an Edit carries the file before and
// after, a Read the file's text, an agent its token usage. None of that is drawn (the cards
// draw the call's input and the result's text content), yet it was most of what a tool-heavy
// turn put on the socket.

//----------------- THE FIELDS THE CLIENT READS ------------

/**
 * The structured result of a tool call as the client receives it: the few fields any of its
 * readers use. Every field is optional. A tool carries only the ones TOOL_USE_RESULT_FIELDS
 * lists for it, and only when the provider's value has the type declared here.
 */
export type ToolUseResultSummary = {
  /** The background task a Workflow, a Monitor or a remote Agent launched. */
  taskId?: string;
  /** The background shell a Bash command was moved to. */
  backgroundTaskId?: string;
  /** The subagent an Agent call ran; the SDK's task events use the same id for a background one. */
  agentId?: string;
  /** The workflow run, which names the run's journal. */
  runId?: string;
  /** Set on an agent's launch acknowledgement, which is not its answer. */
  isAsync?: boolean;
  /** How many files a search matched. */
  numFiles?: number;
  /** The files a search matched, listed in its result card. */
  filenames?: string[];
  /**
   * Claude Code's diff of the files a Bash command changed. Its inside is still the provider's
   * JSON: utils/bashEditDiff.ts checks every part of it before it is drawn or counted.
   */
  bashEditDiff?: Record<string, unknown>;
  /**
   * The task a TaskCreate made or a TaskGet read: its `id` (which later TaskUpdate calls name),
   * `subject` and `status`. Still the provider's JSON inside: shared/checklist.ts checks each part.
   */
  task?: Record<string, unknown>;
  /** The whole tracker a TaskList read, each entry like `task`. */
  tasks?: Record<string, unknown>[];
};

/** One field of ToolUseResultSummary. */
export type ToolUseResultField = keyof ToolUseResultSummary;

const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);
const isRecordArray = (value: unknown): value is Record<string, unknown>[] => Array.isArray(value) && value.every(isRecord);

// The provider's value is untrusted JSON: a field is kept only when it has its declared type.
const FIELD_TYPES: { [Field in ToolUseResultField]-?: (value: unknown) => value is NonNullable<ToolUseResultSummary[Field]> } = {
  taskId: isString,
  backgroundTaskId: isString,
  agentId: isString,
  runId: isString,
  isAsync: isBoolean,
  numFiles: isFiniteNumber,
  filenames: isStringArray,
  bashEditDiff: isRecord,
  task: isRecord,
  tasks: isRecordArray,
};

//----------------- PER TOOL ------------

// `Task` is what Claude Code called the Agent tool before; older transcripts still say it.
const AGENT_FIELDS: readonly ToolUseResultField[] = ['agentId', 'isAsync', 'taskId'];
const SEARCH_FIELDS: readonly ToolUseResultField[] = ['numFiles', 'filenames'];

/**
 * The allow-list: for each tool, the fields of its structured result the client reads. A tool
 * that is not listed keeps nothing; neither does a field that is not listed for its tool.
 *
 * Who reads them (src/modules/chat):
 * - Bash `backgroundTaskId`, Agent `agentId`/`taskId`, Workflow and Monitor `taskId`:
 *   utils/backgroundTasks.ts (`readBackgroundTaskId`) and hooks/useChatMessages.ts, which pair
 *   a background task with the card that launched it.
 * - Bash `bashEditDiff`: utils/bashEditDiff.ts, the files a command changed, drawn under the
 *   command (tools/BashEditDiff.tsx) and counted into the turn's files card (utils/transcriptTurns.ts).
 * - Agent `isAsync`: tools/SubagentPanel.tsx, so a launch acknowledgement does not read as done.
 * - Workflow `runId`: tools/WorkflowPanel.tsx.
 * - Grep and Glob `numFiles`/`filenames`: tools/configs/toolConfigs.ts, the result card.
 * - TaskCreate and TaskGet `task`, TaskList `tasks`: shared/checklist.ts, which replays the live
 *   stream's task calls into the checklist panel (a TaskUpdate names the id a TaskCreate got).
 *
 * src/modules/chat/tests/toolUseResultAllowList.test.ts fails when the client reads a field
 * no tool keeps here, or stops reading one that is kept.
 */
export const TOOL_USE_RESULT_FIELDS: Readonly<Record<string, readonly ToolUseResultField[]>> = {
  Bash: ['backgroundTaskId', 'bashEditDiff'],
  Agent: AGENT_FIELDS,
  Task: AGENT_FIELDS,
  Workflow: ['taskId', 'runId'],
  Monitor: ['taskId'],
  Grep: SEARCH_FIELDS,
  Glob: SEARCH_FIELDS,
  TaskCreate: ['task'],
  TaskGet: ['task'],
  TaskList: ['tasks'],
};

// A Map, so a tool named like an Object.prototype member finds nothing.
const FIELDS_BY_TOOL = new Map(Object.entries(TOOL_USE_RESULT_FIELDS));

/** True when `toolName`'s structured result keeps any field at all. */
export function keepsToolUseResultFields(toolName: string): boolean {
  return FIELDS_BY_TOOL.has(toolName);
}

/**
 * The part of one tool call's structured result the client reads: the fields
 * TOOL_USE_RESULT_FIELDS lists for `toolName` that `value` has with their declared types.
 * Undefined when that is nothing, when the tool keeps nothing, or when the call's tool is not
 * known (`toolName` undefined). Pure: `value` is not modified, and the result shares no
 * container with it except a kept `filenames` array or `bashEditDiff` object.
 */
export function pickToolUseResult(toolName: string | undefined, value: unknown): ToolUseResultSummary | undefined {
  const fields = toolName === undefined ? undefined : FIELDS_BY_TOOL.get(toolName);
  if (!fields || !isRecord(value)) {
    return undefined;
  }

  const kept = fields.filter((field) => FIELD_TYPES[field](value[field]));
  return kept.length > 0
    ? Object.fromEntries(kept.map((field) => [field, value[field]])) as ToolUseResultSummary
    : undefined;
}
