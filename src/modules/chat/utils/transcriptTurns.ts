import { CHECKLIST_TOOL, TASK_TOOLS, readToolPayload } from '@shared/checklist';
import type { ChatImage, ChatMessage, DiffStats } from '@/shared/types';
import { formatToolDisplayName, getToolConfig } from '@/modules/chat/tools/configs/toolConfigs';
import { readBashEditDiff } from '@/modules/chat/utils/bashEditDiff';
import type { BashEditDiffHunk } from '@/modules/chat/utils/bashEditDiff';
import { calculateDiff, parseToolPayload, summarizeDiff } from '@/modules/chat/utils/messageTransforms';
import { firstThinkingLine, thinkingSeconds } from '@/modules/chat/utils/thinking';

/*
 * The transcript's row model (docs/fork/LAYOUT.md, "Transcript grammar"). A transcript is a list
 * of turns: a user message and everything the agent did until the next one. Within a turn, prose
 * and the other messages are rows of their own; every run of tool calls, thinking and checklist
 * updates between them is one activity; a finished turn closes with a turn end. The projection
 * is pure and runs on every stream tick, so every item it returns is reused while its inputs are
 * the same rows: a memoized row then bails out, and a tick re-renders only the row it changed.
 */

//----------------- ITEMS ------------

/** What an activity's summary counts, in the order the summary names them. */
export const ACTIVITY_VERBS = ['thought', 'read', 'searched', 'fetched', 'ran', 'edited', 'wrote', 'checklist', 'used'] as const;
export type ActivityVerb = typeof ACTIVITY_VERBS[number];

/** One call (or one thinking block) as a line: its verb and what it worked on. */
export type ActivityCall = {
  verb: ActivityVerb;
  /** A file's name, a command, a pattern: shown after the verb. Empty when there is none. */
  target: string;
  /** Thinking only: whole seconds, when the transcript's times tell. */
  seconds?: number;
};

export type VerbCount = {
  verb: ActivityVerb;
  count: number;
  /** Thinking only: the seconds of every thinking block counted, summed. */
  seconds?: number;
};

/**
 * The collapsed activity's line: a single call shows its own line; a run of several, counts by
 * verb. File changes are counted only when there is nothing else to say: the edit lines under
 * the summary already name them.
 */
export type ActivitySummary =
  | { kind: 'call'; call: ActivityCall }
  | { kind: 'counts'; counts: VerbCount[] };

/** A file a run of calls changed: its total, and what the editor opens to show it. */
export type FileChange = {
  path: string;
  /** `new` when the first change to the file wrote it whole (Write). */
  kind: 'edit' | 'new';
  added: number;
  removed: number;
  /** The diff handed to onFileOpen; one change's own strings, or its hunks one after another. */
  diff: { old_string: string; new_string: string };
};

export type MessageItem = {
  kind: 'message';
  message: ChatMessage;
  /** The row drawn above it, for MessageComponent's grouping. */
  prev: ChatMessage | null;
  timestamp: ChatMessage['timestamp'];
};

export type ActivityItem = {
  kind: 'activity';
  /** The calls and thinking blocks it folds, in order; the rows it expands to. */
  rows: ChatMessage[];
  /** The row before the run: what the first thinking block's seconds count from. */
  before: ChatMessage | null;
  timestamp: ChatMessage['timestamp'];
  summary: ActivitySummary;
  /** Calls that came back with an error. */
  failed: number;
  edits: FileChange[];
  /** Pictures the run's tools returned, in order, each once (docs/fork/TOOL_IMAGES.md). */
  images: ChatImage[];
  /** The run is the end of a turn still running. */
  live: boolean;
  /** While live: the call in progress (no result yet), and its row. */
  current: { call: ActivityCall; row: ChatMessage } | null;
};

export type TurnEndItem = {
  kind: 'turn-end';
  /** The turn's own rows after its user message: what the item is built from. */
  rows: ChatMessage[];
  /** The row the turn end follows. */
  after: ChatMessage;
  timestamp: ChatMessage['timestamp'];
  /** The model of the turn's last reply that names one. */
  model: string | undefined;
  /** The turn's prose replies, in order, for copy and speak. */
  prose: string[];
  files: FileChange[];
  totals: DiffStats;
};

export type TranscriptItem = MessageItem | ActivityItem | TurnEndItem;

//----------------- CLASSIFYING ROWS ------------

// A row the reader has to see or answer is never folded: an agent's or a workflow's row is its
// whole card (status, timeline, result), a plan waits for approval, a question for its answer.
const STANDALONE_TOOLS: ReadonlySet<string> = new Set(['Workflow', 'ExitPlanMode', 'exit_plan_mode', 'AskUserQuestion']);

const isActivityRow = (message: ChatMessage): boolean => Boolean(
  message.isThinking
  || (message.isToolUse && message.toolName && !message.isSubagentContainer && !STANDALONE_TOOLS.has(message.toolName)),
);

/** A side question's question is an aside, not a turn of the session. */
const startsTurn = (message: ChatMessage): boolean => message.type === 'user' && !message.sideQuestion;

const isProse = (message: ChatMessage): boolean => message.type === 'assistant'
  && !message.isToolUse && !message.isThinking && !message.isTaskNotification && !message.sideQuestion
  && !message.compact && !message.contextCleared && Boolean(String(message.content ?? '').trim());

//----------------- VERBS ------------

type ToolInput = Record<string, unknown>;

const readText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const basename = (filePath: string): string => filePath.split(/[\\/]/).pop() || filePath;
const filePathOf = (input: ToolInput): string =>
  readText(input.file_path) || readText(input.notebook_path) || readText(input.path);

/** What the tool config says a call operated on: its value (Read's path, Bash's command) or title. */
function previewOf(message: ChatMessage): string {
  const config = getToolConfig(message.toolName || 'UnknownTool').input;
  const parsed = parseToolPayload(message.toolInput);
  const title = typeof config.title === 'function' ? config.title(parsed) : config.title;
  return String(config.getValue?.(parsed) || title || message.displayText || '').trim();
}

type TargetReader = (message: ChatMessage, input: ToolInput) => string;

const TARGETS = {
  preview: (message) => previewOf(message),
  file: (message, input) => basename(filePathOf(input) || previewOf(message)),
  tool: (message) => formatToolDisplayName(String(message.toolName)),
} satisfies Record<string, TargetReader>;

type VerbSpec = {
  tools: readonly string[];
  target: keyof typeof TARGETS;
  /** Counted by file, not by call: reading one file twice reads one file. */
  perFile?: boolean;
  /** A file change: told by the edit lines, so counted in the summary only when alone. */
  changesFiles?: boolean;
};

const TOOL_VERBS: Record<Exclude<ActivityVerb, 'thought' | 'used'>, VerbSpec> = {
  read: { tools: ['Read', 'NotebookRead'], target: 'file', perFile: true },
  searched: { tools: ['Grep', 'Glob', 'WebSearch', 'ToolSearch'], target: 'preview' },
  fetched: { tools: ['WebFetch'], target: 'preview' },
  ran: { tools: ['Bash', 'PowerShell', 'exec'], target: 'preview' },
  edited: { tools: ['Edit', 'MultiEdit', 'ApplyPatch', 'NotebookEdit'], target: 'file', perFile: true, changesFiles: true },
  wrote: { tools: ['Write'], target: 'file', perFile: true, changesFiles: true },
  checklist: { tools: [CHECKLIST_TOOL, 'TodoRead', ...TASK_TOOLS], target: 'preview' },
};

/** Any other tool (MCP, skills, provider extras) is "used". */
const USED: VerbSpec = { tools: [], target: 'tool' };

const VERB_OF_TOOL = new Map<string, ActivityVerb>(
  Object.entries(TOOL_VERBS).flatMap(([verb, spec]) => spec.tools.map((tool) => [tool, verb as ActivityVerb] as const)),
);

const specOf = (verb: ActivityVerb): VerbSpec => (verb === 'thought' || verb === 'used' ? USED : TOOL_VERBS[verb]);

/** One row of a run, read once: its line, and what it counts as (a call, or a file). */
type RowReading = { call: ActivityCall; unit: string };

function readRow(message: ChatMessage, previous: ChatMessage | null): RowReading {
  if (message.isThinking) {
    const seconds = thinkingSeconds(message, previous);
    return {
      call: { verb: 'thought', target: firstThinkingLine(String(message.content ?? '')), ...(seconds ? { seconds } : {}) },
      unit: String(message.timestamp),
    };
  }
  const verb = VERB_OF_TOOL.get(String(message.toolName)) ?? 'used';
  const spec = specOf(verb);
  const input = readToolPayload(message.toolInput) ?? {};
  const target = TARGETS[spec.target](message, input);
  return { call: { verb, target }, unit: spec.perFile ? filePathOf(input) || target : String(message.toolId ?? message.timestamp) };
}

function countVerbs(readings: RowReading[]): VerbCount[] {
  return ACTIVITY_VERBS.flatMap((verb) => {
    const own = readings.filter((reading) => reading.call.verb === verb);
    if (own.length === 0) return [];
    const seconds = own.reduce((sum, reading) => sum + (reading.call.seconds ?? 0), 0);
    return [{ verb, count: new Set(own.map((reading) => reading.unit)).size, ...(seconds > 0 ? { seconds } : {}) }];
  });
}

function summarize(readings: RowReading[]): ActivitySummary {
  if (readings.length === 1) {
    return { kind: 'call', call: readings[0].call };
  }
  const counts = countVerbs(readings);
  const told = counts.filter((count) => !specOf(count.verb).changesFiles);
  return { kind: 'counts', counts: told.length > 0 ? told : counts };
}

//----------------- FILE CHANGES ------------

type Hunk = { old: string; new: string };
type FileTouch = { path: string; kind: FileChange['kind']; hunks: Hunk[]; added: number; removed: number };
type Touch = Omit<FileTouch, 'added' | 'removed'>;
type TouchReader = (message: ChatMessage) => Touch[];

const readHunks = (value: unknown): Hunk[] => (Array.isArray(value) ? value : [])
  .map((edit) => readToolPayload(edit) ?? {})
  .map((edit) => ({ old: String(edit.old_string ?? ''), new: String(edit.new_string ?? '') }));

/** A file tool's change, read from its input: only a call that came back without an error changed anything. */
const fromInput = (read: (input: ToolInput) => Touch): TouchReader => (message) =>
  (message.toolResult && !message.toolResult.isError ? [read(readToolPayload(message.toolInput) ?? {})] : []);

/** A unified-diff side's lines: context belongs to both sides, `-` lines to the old, `+` lines to the new. */
const sideOf = (hunk: BashEditDiffHunk, mark: '-' | '+'): string => hunk.lines
  .filter((line) => line[0] === ' ' || line[0] === mark)
  .map((line) => line.slice(1))
  .join('\n');

/**
 * The files a Bash command changed, as Claude Code diffed them on disk (`bashEditDiff`): a
 * `sed -i` or a heredoc counts like an Edit. Read whatever the exit code, since a failing command
 * can still have written; a command the CLI did not diff changes nothing here.
 */
const fromBashDiff: TouchReader = (message) => (readBashEditDiff(message.toolResult?.toolUseResult)?.files ?? [])
  .map((file) => ({
    path: file.filePath,
    kind: file.created ? 'new' : 'edit',
    hunks: file.hunks.map((hunk) => ({ old: sideOf(hunk, '-'), new: sideOf(hunk, '+') })),
  }));

/** How each file-changing tool names the file and the change (untrusted provider JSON). */
const FILE_TOUCH_READERS: Partial<Record<string, TouchReader>> = {
  Edit: fromInput((input) => ({ path: readText(input.file_path), kind: 'edit', hunks: readHunks([input]) })),
  ApplyPatch: fromInput((input) => ({ path: readText(input.file_path), kind: 'edit', hunks: readHunks([input]) })),
  MultiEdit: fromInput((input) => ({ path: readText(input.file_path), kind: 'edit', hunks: readHunks(input.edits) })),
  Write: fromInput((input) => ({ path: readText(input.file_path), kind: 'new', hunks: [{ old: '', new: String(input.content ?? '') }] })),
  NotebookEdit: fromInput((input) => ({
    path: readText(input.notebook_path),
    kind: 'edit',
    hunks: [{ old: '', new: input.edit_mode === 'delete' ? '' : String(input.new_source ?? '') }],
  })),
  Bash: fromBashDiff,
};

const sumStats = (stats: DiffStats[]): DiffStats => stats.reduce(
  (sum, { added, removed }) => ({ added: sum.added + added, removed: sum.removed + removed }),
  { added: 0, removed: 0 },
);

// A row's changes are read and diffed once: the activity and its turn end both total them, and a
// long session's turn ends are rebuilt when an older page arrives.
const fileTouches = new WeakMap<ChatMessage, FileTouch[]>();

/** The files a call changed, each with its line counts; none for a call still running. */
function readFileTouches(message: ChatMessage): FileTouch[] {
  const cached = fileTouches.get(message);
  if (cached !== undefined) return cached;
  const reader = FILE_TOUCH_READERS[String(message.toolName)];
  const touches = reader && message.isToolUse ? reader(message) : [];
  const result = touches
    .filter((touch) => touch.path)
    .map((touch) => ({ ...touch, ...sumStats(touch.hunks.map((hunk) => summarizeDiff(calculateDiff(hunk.old, hunk.new)))) }));
  fileTouches.set(message, result);
  return result;
}

/** The files a run of rows changed, one entry per path in the order they were first touched. */
/** The pictures the rows' tools returned, in order; one seen twice (the same screenshot) shows once. */
function collectImages(rows: ChatMessage[]): ChatImage[] {
  const byPath = new Map(rows.flatMap((row) => row.toolResult?.images ?? []).map((image) => [image.path, image]));
  return [...byPath.values()];
}

function collectFileChanges(rows: ChatMessage[]): FileChange[] {
  const byPath = rows
    .flatMap(readFileTouches)
    .reduce((files, touch) => {
      const seen = files.get(touch.path);
      return files.set(touch.path, seen
        ? { ...seen, hunks: [...seen.hunks, ...touch.hunks], added: seen.added + touch.added, removed: seen.removed + touch.removed }
        : touch);
    }, new Map<string, FileTouch>());
  return [...byPath.values()].map(({ path, kind, hunks, added, removed }) => ({
    path,
    kind,
    added,
    removed,
    diff: {
      old_string: hunks.map((hunk) => hunk.old).join('\n\n'),
      new_string: hunks.map((hunk) => hunk.new).join('\n\n'),
    },
  }));
}

//----------------- IDENTITY ------------

const sameRows = (a: ChatMessage[], b: ChatMessage[]): boolean =>
  a.length === b.length && a.every((row, index) => row === b[index]);

/**
 * Reuses the item built from the same rows (and the same extra inputs) on an earlier pass.
 * Keyed weakly on one row, so an entry goes with its rows.
 */
function reuse<Item extends { rows: ChatMessage[] }, Extra extends unknown[]>(
  cache: WeakMap<ChatMessage, { extra: Extra; item: Item }>,
  key: ChatMessage,
  rows: ChatMessage[],
  extra: Extra,
  build: () => Item,
): Item {
  const cached = cache.get(key);
  if (cached && sameRows(cached.item.rows, rows) && cached.extra.every((value, index) => value === extra[index])) {
    return cached.item;
  }
  const item = build();
  cache.set(key, { extra, item });
  return item;
}

const messageItems = new WeakMap<ChatMessage, MessageItem>();
const activityItems = new WeakMap<ChatMessage, { extra: [ChatMessage | null, boolean]; item: ActivityItem }>();
const turnEndItems = new WeakMap<ChatMessage, { extra: []; item: TurnEndItem }>();

function messageItem(message: ChatMessage, prev: ChatMessage | null): MessageItem {
  const cached = messageItems.get(message);
  if (cached && cached.prev === prev) return cached;
  const item: MessageItem = { kind: 'message', message, prev, timestamp: message.timestamp };
  messageItems.set(message, item);
  return item;
}

function activityItem(rows: ChatMessage[], before: ChatMessage | null, live: boolean): ActivityItem {
  return reuse(activityItems, rows[0], rows, [before, live], () => {
    const readings = rows.map((row, index) => readRow(row, index === 0 ? before : rows[index - 1]));
    const last = rows[rows.length - 1];
    const running = live && last.isToolUse && !last.toolResult;
    return {
      kind: 'activity',
      rows,
      before,
      timestamp: rows[0].timestamp,
      summary: summarize(readings),
      failed: rows.filter((row) => row.toolResult?.isError).length,
      edits: collectFileChanges(rows),
      images: collectImages(rows),
      live,
      current: running ? { call: readings[readings.length - 1].call, row: last } : null,
    };
  });
}

function turnEndItem(rows: ChatMessage[], after: ChatMessage): TurnEndItem {
  return reuse(turnEndItems, after, rows, [], () => {
    const files = collectFileChanges(rows);
    return {
      kind: 'turn-end',
      rows,
      after,
      timestamp: after.timestamp,
      model: rows.reduce<string | undefined>((model, row) => (row.type === 'assistant' && row.model ? row.model : model), undefined),
      prose: rows.filter(isProse).map((row) => String(row.content)),
      files,
      totals: sumStats(files),
    };
  });
}

//----------------- PROJECTION ------------

type Indexed = { row: ChatMessage; prev: ChatMessage | null };

/** Splits rows into runs: consecutive activity rows form one run, every other row its own. */
function runsOf(rows: Indexed[]): Indexed[][] {
  return rows.reduce<Indexed[][]>((runs, entry) => {
    const last = runs[runs.length - 1];
    if (last && isActivityRow(entry.row) && isActivityRow(last[0].row)) {
      last.push(entry);
    } else {
      runs.push([entry]);
    }
    return runs;
  }, []);
}

function projectRows(rows: Indexed[], liveEnd: boolean): TranscriptItem[] {
  const runs = runsOf(rows);
  return runs.flatMap((run, index): TranscriptItem[] => (isActivityRow(run[0].row)
    ? [activityItem(run.map((entry) => entry.row), run[0].prev, liveEnd && index === runs.length - 1)]
    : run.map((entry) => messageItem(entry.row, entry.prev))));
}

/**
 * One turn's items. The turn end follows the turn's last own row: a side question asked at the
 * end stays after it, its two halves together.
 */
/**
 * Whether a turn end has more to say than the time: a turn of errors alone (no model, no prose,
 * no files) gets none, its error row already carries the time.
 */
const saysSomething = ({ model, prose, files }: TurnEndItem): boolean => Boolean(model) || prose.length > 0 || files.length > 0;

function projectTurn(turn: Indexed[], finished: boolean): TranscriptItem[] {
  const own = turn.filter((entry) => !entry.row.sideQuestion);
  const agentRows = own.filter((entry) => !startsTurn(entry.row)).map((entry) => entry.row);
  const end = finished && agentRows.length > 0 ? turnEndItem(agentRows, agentRows[agentRows.length - 1]) : null;
  if (!end || !saysSomething(end)) {
    return projectRows(turn, !finished);
  }
  const split = turn.findIndex((entry) => entry.row === end.after) + 1;
  return [
    ...projectRows(turn.slice(0, split), false),
    end,
    ...projectRows(turn.slice(split), false),
  ];
}

export type TranscriptProjectionOptions = {
  /** Thinking rows are drawn; hidden ones are left out, so they never split a run. */
  showThinking: boolean;
  /** A run is in flight: the last turn has no end yet, and its last activity is live. */
  isProcessing: boolean;
};

/** The transcript's rows: messages, activities and turn ends, from the visible messages. */
export function projectTranscript(messages: ChatMessage[], { showThinking, isProcessing }: TranscriptProjectionOptions): TranscriptItem[] {
  const shown = messages.filter((message) => showThinking || !message.isThinking);
  const turns = shown
    .map((row, index): Indexed => ({ row, prev: index > 0 ? shown[index - 1] : null }))
    .reduce<Indexed[][]>((all, entry) => {
      if (all.length === 0 || startsTurn(entry.row)) {
        all.push([entry]);
      } else {
        all[all.length - 1].push(entry);
      }
      return all;
    }, []);
  return turns.flatMap((turn, index) => projectTurn(turn, index < turns.length - 1 || !isProcessing));
}

/** One handler per item kind: a dispatch table over the transcript's items. */
export type ItemHandlers<Result> = {
  [K in TranscriptItem['kind']]: (item: Extract<TranscriptItem, { kind: K }>) => Result;
};

/** Runs the handler for the item's kind. */
export function visitItem<Result>(item: TranscriptItem, handlers: ItemHandlers<Result>): Result {
  // The table is exhaustive by its type; TypeScript cannot tie the item to its own handler.
  return (handlers[item.kind] as (item: TranscriptItem) => Result)(item);
}

const MESSAGES_OF: ItemHandlers<ChatMessage[]> = {
  message: (item) => [item.message],
  activity: (item) => item.rows,
  'turn-end': () => [],
};

/** The message rows an item draws, in order: what the transcript's row keys count. */
export const itemMessages = (item: TranscriptItem): ChatMessage[] => visitItem(item, MESSAGES_OF);
