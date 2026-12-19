import fsp from 'node:fs/promises';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';
import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { resolveRunnableWorkspaceRoots } from '@/modules/providers/list/codex/codex-workspace-roots.js';
import { readFileLines } from '@/shared/file-lines.js';
import { parseFilesInputTag, toImageAttachments } from '@/shared/image-attachments.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import { prepareTranscriptMessages } from '@/shared/message-unification.js';
import type {
  AnyRecord,
  FetchHistoryOptions,
  FetchHistoryResult,
  MemoryCitation,
  NormalizedMessage,
  SubagentActivity,
  SubagentInfo,
} from '@/shared/types.js';
import {
  AppError,
  createNormalizedMessage,
  generateMessageId,
  readObjectRecord,
  sliceTailPage,
  truncateSubagentActivity,
} from '@/shared/utils.js';

const PROVIDER = 'codex';

/**
 * How far up the `~/.codex/sessions/<year>/<month>/<day>` tree a subagent
 * rollout is searched for when it is not next to its parent. Spawned agents
 * are written seconds after the parent, so one directory level up (the month)
 * already covers a run that crosses midnight.
 */
const SUBAGENT_LOOKUP_PARENT_LEVELS = 2;

/**
 * Upper bound on how much of a subagent's timeline is sent to the client. A
 * long-running agent can record hundreds of tool calls, and the transcript only
 * ever shows them behind a collapsed header, so shipping the whole history on
 * every load costs far more than it shows.
 */
const MAX_TRANSMITTED_SUBAGENT_ACTIVITIES = 200;

type CodexHistoryResult = {
  messages: AnyRecord[];
  total?: number;
  hasMore?: boolean;
  offset?: number;
  limit?: number | null;
  tokenUsage?: unknown;
};

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** A `user_message` event the user typed, as opposed to an injected or empty one. */
function isVisibleCodexUserMessage(payload: AnyRecord): boolean {
  return (!payload.kind || payload.kind === 'plain')
    && typeof payload.message === 'string'
    && payload.message.trim().length > 0;
}

/**
 * Follows which turn a Codex rollout is inside as its rows stream past.
 *
 * Codex writes no per-row id — every line is `{timestamp, type, payload}` and
 * the `user_message` event that carries a prompt has no identity of its own —
 * so a turn id is the only durable address a user message has. Turns are
 * bracketed by rows that do carry `turn_id`: `task_started` opens one,
 * `turn_context` restates it, `task_complete` closes it, and the prompt is
 * written between them. That id is also exactly what `thread/fork` cuts at,
 * which is what makes "edit this message" and "fork from here" addressable
 * for Codex at all.
 *
 * `thread_rolled_back` retires the last N turns in place: the rows stay in the
 * file, but the turns are no longer part of the thread and the fork endpoint
 * refuses to cut at one. They are tracked here so a retired turn is never
 * offered as an anchor, rather than discovered when the fork fails.
 */
function createCodexTurnTracker() {
  /** Turn ids still part of the conversation, oldest first. */
  const liveTurnIds: string[] = [];
  const seenTurnIds = new Set<string>();
  const rolledBackTurnIds = new Set<string>();
  let currentTurnId: string | undefined;

  return {
    /** Feeds one rollout row in. */
    observe(entryType: unknown, payload: AnyRecord): void {
      if (entryType === 'event_msg' && payload.type === 'thread_rolled_back') {
        const retiredTurns = Number(payload.num_turns);
        for (let retired = 0; retired < retiredTurns && liveTurnIds.length > 0; retired++) {
          rolledBackTurnIds.add(liveTurnIds.pop() as string);
        }
        currentTurnId = undefined;
        return;
      }

      const turnId = readNonEmptyString(payload.turn_id);
      if (!turnId) {
        return;
      }
      currentTurnId = turnId;
      if (!seenTurnIds.has(turnId)) {
        seenTurnIds.add(turnId);
        liveTurnIds.push(turnId);
      }
    },
    /** The turn the rows being read belong to, or undefined outside one. */
    getCurrentTurnId(): string | undefined {
      return currentTurnId;
    },
    getLiveTurnIds(): string[] {
      return liveTurnIds;
    },
    isRolledBack(turnId: string): boolean {
      return rolledBackTurnIds.has(turnId);
    },
  };
}

/**
 * Reads the turns a Codex rollout still contains, oldest first.
 *
 * A separate pass rather than a by-product of the transcript reader: this runs
 * once when a message is edited, while the reader runs on every history fetch,
 * and both share the one rule for what a live turn is.
 */
async function readCodexLiveTurnIds(filePath: string): Promise<string[]> {
  const turns = createCodexTurnTracker();
  for await (const line of readCodexRolloutLines(filePath)) {
    const row = parseCodexRolloutRow(line);
    if (row) {
      turns.observe(row.entry.type, row.payload);
    }
  }

  return turns.getLiveTurnIds();
}

/** The folders under the Codex home that hold rollouts. */
const CODEX_ROLLOUT_STORES = ['sessions', 'archived_sessions'];

/** Resolve reference-backed history without requiring the source to remain indexed. */
async function findCodexHistorySource(filePath: string, threadId: string): Promise<string | null> {
  const indexed = await readIndexedHistorySource(filePath, threadId);
  if (indexed) {
    return indexed;
  }
  const home = codexHomeOfRollout(filePath);
  if (!home) {
    return null;
  }
  // [local] A later segment of a continued thread names the segment before
  // it, whose file is `…-<thread>_<segment>.jsonl`: searched after the
  // thread's own file in either store.
  const searches = [`-${threadId}.jsonl`, `_${threadId}.jsonl`]
    .flatMap((suffix) => CODEX_ROLLOUT_STORES.map((store) => ({ directory: path.join(home, store), suffix })));
  for (const { directory, suffix } of searches) {
    const found = await findFileWithSuffix(directory, suffix, 3);
    if (found) return found;
  }
  return null;
}

/**
 * [local] A thread can live in several rollout files (Codex continues an
 * edited thread in a new `…-<thread>_<segment>.jsonl` file under the same
 * id), and the row follows the newest one. A `history_base` byte boundary
 * always refers to the thread's own `…-<thread>.jsonl` file, so the indexed
 * path is only a shortcut when it is that file — and never the file being
 * read, whose base it would otherwise resolve to itself.
 */
async function readIndexedHistorySource(filePath: string, threadId: string): Promise<string | null> {
  const indexed = sessionsDb.getSessionByProviderSessionId(threadId);
  const jsonlPath = indexed?.provider === PROVIDER ? indexed.jsonl_path : null;
  if (
    !jsonlPath
    || !path.basename(jsonlPath).endsWith(`-${threadId}.jsonl`)
    || path.resolve(jsonlPath) === path.resolve(filePath)
  ) {
    return null;
  }
  try {
    return (await fsp.stat(jsonlPath)).isFile() ? jsonlPath : null;
  } catch {
    // The native CLI can archive a rollout without updating the app row.
    return null;
  }
}

/** The Codex home a rollout is stored under: the parent of its nearest `sessions` / `archived_sessions` folder. */
function codexHomeOfRollout(filePath: string): string | null {
  for (let directory = path.dirname(filePath); path.dirname(directory) !== directory; directory = path.dirname(directory)) {
    if (CODEX_ROLLOUT_STORES.includes(path.basename(directory))) {
      return path.dirname(directory);
    }
  }
  return null;
}

/**
 * Codex 0.160 paginated forks keep a frozen prefix in `history_base` instead
 * of copying it. Read each ancestor only through its recorded byte boundary,
 * then the child's own rows. `forked_from_id` alone also appears on copied
 * legacy rollouts and must never cause history to be included twice.
 */
async function* readCodexRolloutLines(
  filePath: string,
  endByteOffset?: number,
  ancestors = new Set<string>(),
): AsyncGenerator<string> {
  const canonicalPath = await fsp.realpath(filePath);
  if (ancestors.has(canonicalPath) || ancestors.size >= 128) {
    throw new AppError('Codex fork history contains a cyclic or excessively deep source chain.', {
      code: 'CODEX_HISTORY_SOURCE_INVALID', statusCode: 502,
    });
  }
  if (endByteOffset !== undefined && (await fsp.stat(canonicalPath)).size < endByteOffset) {
    throw new AppError('The source transcript is shorter than the Codex fork snapshot.', {
      code: 'CODEX_HISTORY_SOURCE_INVALID', statusCode: 502,
    });
  }
  if (endByteOffset === 0) return;
  const nextAncestors = new Set(ancestors).add(canonicalPath);
  const lines = readFileLines(canonicalPath, { end: endByteOffset === undefined ? undefined : endByteOffset - 1 });
  let readMetadata = false;
  for await (const line of lines) {
    const entry = readMetadata ? undefined : parseRolloutRecord(line);
    if (entry?.type === 'session_meta') {
      readMetadata = true;
      yield* await historyBaseLines(canonicalPath, readObjectRecord(entry.payload), nextAncestors);
    }
    yield line;
  }
}

/** A rollout line as an object record; undefined for a malformed row, which is skipped. */
function parseRolloutRecord(line: string): AnyRecord | undefined {
  try {
    return readObjectRecord(JSON.parse(line)) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The ancestor's lines a fork's `session_meta` points at through `history_base`;
 * none without one. Returns the ancestor's reader itself rather than yielding
 * from it, so its lines do not pass through one more generator each.
 */
async function historyBaseLines(
  canonicalPath: string,
  payload: AnyRecord | null,
  ancestors: Set<string>,
): Promise<AsyncIterable<string> | string[]> {
  if (payload?.history_base == null) {
    return [];
  }
  const { threadId, offset } = readHistoryBoundary(payload.history_base);
  const sourcePath = await findCodexHistorySource(canonicalPath, threadId);
  if (!sourcePath) {
    throw new AppError('The source transcript referenced by this Codex fork is unavailable.', {
      code: 'CODEX_HISTORY_SOURCE_UNAVAILABLE', statusCode: 502,
    });
  }
  return readCodexRolloutLines(sourcePath, offset, ancestors);
}

/** A `history_base`'s source thread and byte boundary; throws when either is not usable. */
function readHistoryBoundary(value: unknown): { threadId: string; offset: number } {
  const base = readObjectRecord(value);
  const threadId = readNonEmptyString(base?.thread_id);
  const offset = base?.end_byte_offset;
  if (!threadId || !/^[a-zA-Z0-9-]+$/.test(threadId)
    || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw new AppError('Codex fork history has an invalid source boundary.', {
      code: 'CODEX_HISTORY_SOURCE_INVALID', statusCode: 502,
    });
  }
  return { threadId, offset };
}

/** One rollout row whose line parsed and whose payload is an object. */
type CodexRolloutRow = { entry: AnyRecord; payload: AnyRecord };

/**
 * Parses one rollout line into a row. The JSONL is written by another program,
 * so this is the one place it is checked: blank and malformed lines, lines that
 * are not a JSON object (a bare `null` among them), and rows without an object
 * payload yield null.
 *
 * Synchronous on purpose: the readers call it inside their own `for await`
 * over the file's lines. Wrapping it as an async generator instead put a second
 * promise and microtask on every line, which cost about 10% of a history load.
 */
function parseCodexRolloutRow(line: string): CodexRolloutRow | null {
  const entry = parseRolloutRecord(line);
  const payload = readObjectRecord(entry?.payload);
  return entry && payload ? { entry, payload } : null;
}

/**
 * Reads the image attachments Codex records on `user_message` events.
 * Turns sent with `local_image` input items land in `local_images` as file
 * paths (verified against real rollout JSONL); the `images` array can carry
 * base64 data URLs, which are passed through as inline `data` attachments so
 * the UI can preview them without a file lookup.
 *
 * Exported for tests.
 */
export function extractCodexUserImages(
  payload: AnyRecord | null | undefined,
): Array<{ path?: string; data?: string }> | undefined {
  if (!payload) {
    return undefined;
  }

  const candidates = [
    ...(Array.isArray(payload.local_images) ? payload.local_images : []),
    ...(Array.isArray(payload.images) ? payload.images : []),
  ];

  const attachments: Array<{ path?: string; data?: string }> = [];
  for (const entry of candidates) {
    if (typeof entry !== 'string' || !entry.trim()) {
      continue;
    }
    if (entry.startsWith('data:')) {
      attachments.push({ data: entry });
    } else {
      attachments.push(...toImageAttachments([entry]));
    }
  }

  return attachments.length > 0 ? attachments : undefined;
}

function extractCodexTextContent(content: unknown): string {
  if (!Array.isArray(content)) {
    return typeof content === 'string' ? content : '';
  }

  return content
    .map((item) => {
      if (!item || typeof item !== 'object') {
        return '';
      }

      const record = item as AnyRecord;
      if (
        (record.type === 'input_text' || record.type === 'output_text' || record.type === 'text')
        && typeof record.text === 'string'
      ) {
        return record.text;
      }

      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/** Reads image inputs from a typed UserMessage item. */
function extractCodexTypedUserImages(
  content: unknown,
): Array<{ path?: string; data?: string }> | undefined {
  if (!Array.isArray(content)) {
    return undefined;
  }

  const attachments: Array<{ path?: string; data?: string }> = [];
  for (const rawEntry of content) {
    const entry = readObjectRecord(rawEntry);
    if (!entry) {
      continue;
    }

    const value = entry.type === 'local_image'
      ? readNonEmptyString(entry.path)
      : entry.type === 'image'
        ? readNonEmptyString(entry.image_url)
        : undefined;
    if (!value) {
      continue;
    }
    if (value.startsWith('data:')) {
      attachments.push({ data: value });
    } else {
      attachments.push(...toImageAttachments([value]));
    }
  }

  return attachments.length > 0 ? attachments : undefined;
}

/**
 * Reads the markdown out of Codex's `<proposed_plan>` envelope.
 *
 * Codex delivers a plan as a wrapped assistant message while Claude delivers
 * one as an `ExitPlanMode` call. Recognizing the envelope here lets both end up
 * on the same plan card instead of one provider showing a card and the other
 * showing prose with a stray tag in it. The closing tag is optional because a
 * streamed plan exposes the opening tag first.
 *
 * Exported for tests.
 */
export function readCodexProposedPlan(text: string): string | null {
  const openingTag = /^\s*<proposed_plan>[ \t]*(?:\r?\n)?/i;
  if (!openingTag.test(text)) {
    return null;
  }

  const body = text
    .replace(openingTag, '')
    .replace(/(?:\r?\n)?[ \t]*<\/proposed_plan>\s*$/i, '')
    .trim();

  return body || null;
}

/**
 * The block Codex appends to a reply that leaned on its memory files. It is
 * always the last thing in the message and is meant for programmatic parsing,
 * so it reads as raw XML when left in the prose.
 */
const CODEX_MEMORY_CITATION_BLOCK = /<oai-mem-citation>([\s\S]*?)<\/oai-mem-citation>\s*$/i;

/**
 * Lifts Codex's memory citations out of an assistant reply.
 *
 * The block names the memory files and line ranges the answer drew on, which is
 * worth showing — but as a footnote under the reply, not as markup inside it.
 * The trailing `<rollout_ids>` list is dropped: those are handles to earlier
 * rollouts that the transcript view has no way to open.
 *
 * Exported for tests.
 */
export function readCodexMemoryCitations(text: string): { text: string; memoryCitations?: MemoryCitation[] } {
  const block = CODEX_MEMORY_CITATION_BLOCK.exec(text);
  if (!block) {
    return { text };
  }

  const entries = /<citation_entries>([\s\S]*?)<\/citation_entries>/i.exec(block[1])?.[1] ?? '';
  const memoryCitations: MemoryCitation[] = [];
  for (const line of entries.split('\n')) {
    const entry = line.trim();
    if (!entry) {
      continue;
    }

    const noteMarker = entry.indexOf('|note=');
    const source = (noteMarker === -1 ? entry : entry.slice(0, noteMarker)).trim();
    if (!source) {
      continue;
    }

    const note = noteMarker === -1
      ? ''
      : entry.slice(noteMarker + '|note='.length).trim().replace(/^\[/, '').replace(/\]$/, '').trim();
    memoryCitations.push(note ? { source, note } : { source });
  }

  const prose = text.slice(0, block.index).trimEnd();
  return memoryCitations.length > 0 ? { text: prose, memoryCitations } : { text: prose };
}

function extractCodexToolOutput(output: unknown): string {
  if (typeof output === 'string') {
    return output;
  }

  if (!Array.isArray(output)) {
    return output == null ? '' : JSON.stringify(output);
  }

  return output
    .map((item) => {
      const record = readObjectRecord(item);
      return typeof record?.text === 'string' ? record.text : '';
    })
    .filter(Boolean)
    .join('');
}

// ─── Codex "code mode" exec scripts ─────────────────────────────────────────
// Newer Codex builds (and every Sol-family model) stop calling shell/patch
// tools directly. Instead they emit one `exec` custom tool call whose input is
// a small JavaScript program that awaits `tools.<name>({...})`. Persisting that
// program verbatim is what makes the transcript read as raw machinery, so it is
// parsed back into the operations it performs.

type CodexExecOperation =
  | { kind: 'shell'; command: string; justification?: string }
  | { kind: 'stdin'; chars: string }
  | { kind: 'patch'; patch: string }
  | { kind: 'search'; queries: string[] }
  | { kind: 'plan'; todos: CodexPlanTodo[] };

/** One step of a checklist, in the shape the shared todo renderer consumes. */
type CodexPlanTodo = { content: string; status: string };

/**
 * Decodes one JavaScript string literal (single, double or backtick quoted).
 *
 * Template literals with `${}` interpolation are returned with the expression
 * text intact — the transcript has no bindings to evaluate, and showing the
 * raw template is still far more readable than the surrounding program.
 */
function decodeJavaScriptStringLiteral(literal: string): string {
  if (literal.startsWith('"')) {
    try {
      return JSON.parse(literal) as string;
    } catch {
      return literal.slice(1, -1);
    }
  }

  return literal
    .slice(1, -1)
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([\\'`])/g, '$1');
}

/**
 * Returns the source of the argument list of the call that opens at
 * `openParenIndex`, skipping over parens that appear inside string literals.
 *
 * A plain regex cannot be used here: shell commands routinely embed `(`/`)`
 * and quotes, so the argument object has to be found by balancing.
 */
function readCallArguments(source: string, openParenIndex: number): string | null {
  let depth = 0;
  let quote: string | null = null;

  for (let index = openParenIndex; index < source.length; index += 1) {
    const character = source[index];

    if (quote) {
      if (character === '\\') {
        index += 1;
        continue;
      }
      if (character === quote) {
        quote = null;
      }
      continue;
    }

    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      continue;
    }

    if (character === '(') {
      depth += 1;
      continue;
    }

    if (character === ')') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openParenIndex + 1, index);
      }
    }
  }

  return null;
}

/** Reads `key: "value"` / `"key": "value"` out of an object-literal source. */
function readStringProperty(objectSource: string, key: string): string | undefined {
  const pattern = new RegExp(
    `(?:["']${key}["']|\\b${key})\\s*:\\s*("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)`,
    's',
  );
  const match = pattern.exec(objectSource);
  return match ? decodeJavaScriptStringLiteral(match[1]) : undefined;
}

/** Reads every `q: "..."` entry out of a `web__run` search-query array. */
function readSearchQueries(objectSource: string): string[] {
  const pattern = /(?:["']q["']|\bq)\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/gs;
  return Array.from(objectSource.matchAll(pattern), (match) => decodeJavaScriptStringLiteral(match[1]));
}

/**
 * Finds the patch body an `apply_patch` call is given.
 *
 * The program almost always assigns it to a local first
 * (`const patch = "*** Begin Patch..."; tools.apply_patch(patch)`), so the
 * argument itself is usually an identifier. Scanning the whole script for the
 * literal that carries the patch header covers both forms.
 */
function readPatchLiteral(source: string): string | undefined {
  const pattern = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/gs;
  for (const match of source.matchAll(pattern)) {
    const decoded = decodeJavaScriptStringLiteral(match[1]);
    if (decoded.includes('*** Begin Patch')) {
      return decoded;
    }
  }
  return undefined;
}

/**
 * Reads the steps of an `update_plan` call made from an exec script.
 *
 * The script writes its argument as a JavaScript object literal with unquoted
 * keys, so it is not JSON — each `{step, status}` entry is matched directly.
 */
function readPlanSteps(objectSource: string): CodexPlanTodo[] {
  const todos: CodexPlanTodo[] = [];
  for (const entry of objectSource.matchAll(/\{([^{}]*)\}/g)) {
    const content = readStringProperty(entry[1], 'step') ?? readStringProperty(entry[1], 'content');
    if (content) {
      todos.push({ content, status: readStringProperty(entry[1], 'status') ?? 'pending' });
    }
  }

  return todos;
}

/**
 * Recovers commands a script keeps in a local array and maps over, which is how
 * Codex batches several shell calls:
 *   `const cmds = ["a", "b"]; await Promise.all(cmds.map(command => tools.shell_command({ command })))`
 * The call site then passes `{ command }` shorthand, so there is no literal to
 * read at the call itself.
 */
function readMappedCommandCandidates(source: string): string[] {
  const commands: string[] = [];
  const arrayPattern = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\[([\s\S]*?)\]\s*;/g;
  const stringPattern = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/gs;

  for (const arrayMatch of source.matchAll(arrayPattern)) {
    if (!new RegExp(`\\b${arrayMatch[1]}\\.map\\s*\\(`).test(source)) {
      continue;
    }
    for (const stringMatch of arrayMatch[2].matchAll(stringPattern)) {
      commands.push(decodeJavaScriptStringLiteral(stringMatch[1]));
    }
  }

  return commands;
}

/**
 * Turns one Codex `exec` script into the operations it performs, in source
 * order. An empty result means the script did nothing recognizable and the
 * caller should fall back to showing it as code.
 *
 * Exported for tests.
 */
export function parseCodexExecScript(input: unknown): CodexExecOperation[] {
  const source = typeof input === 'string' ? input : String(input ?? '');
  if (!source.includes('tools.')) {
    return [];
  }

  const script: ExecScriptState = { source, mappedCommandsRead: false };
  return [...source.matchAll(/tools\.([A-Za-z_0-9]+)\s*\(/g)].flatMap((match) => {
    const openParenIndex = match.index + match[0].length - 1;
    const argumentSource = readCallArguments(source, openParenIndex) ?? '';
    return CODEX_EXEC_TOOL_OPERATIONS.get(match[1])?.(argumentSource, script) ?? [];
  });
}

/** What one parse of an exec script shares between its calls. */
type ExecScriptState = {
  source: string;
  /** Shorthand-argument shell calls read the script's mapped commands only once. */
  mappedCommandsRead: boolean;
};

function readShellOperations(argumentSource: string, script: ExecScriptState): CodexExecOperation[] {
  const command = readStringProperty(argumentSource, 'command')
    ?? readStringProperty(argumentSource, 'cmd');
  if (command) {
    return [{ kind: 'shell', command, justification: readStringProperty(argumentSource, 'justification') }];
  }
  if (script.mappedCommandsRead) {
    return [];
  }
  script.mappedCommandsRead = true;
  return readMappedCommandCandidates(script.source).map((mappedCommand) => ({ kind: 'shell', command: mappedCommand }));
}

function readSearchOperations(argumentSource: string): CodexExecOperation[] {
  const queries = readSearchQueries(argumentSource);
  return queries.length > 0 ? [{ kind: 'search', queries }] : [];
}

/** The operations of one `tools.<name>(…)` call, by tool name; other tools perform none that is shown. */
const CODEX_EXEC_TOOL_OPERATIONS = new Map<string, (argumentSource: string, script: ExecScriptState) => CodexExecOperation[]>([
  ['shell_command', readShellOperations],
  ['exec_command', readShellOperations],
  ['write_stdin', (argumentSource) => [{ kind: 'stdin', chars: readStringProperty(argumentSource, 'chars') ?? '' }]],
  ['apply_patch', (argumentSource, script) => {
    const patch = readPatchLiteral(argumentSource) ?? readPatchLiteral(script.source);
    return patch ? [{ kind: 'patch', patch }] : [];
  }],
  ['web__run', readSearchOperations],
  ['web_search', readSearchOperations],
  ['update_plan', (argumentSource) => {
    const todos = readPlanSteps(argumentSource);
    return todos.length > 0 ? [{ kind: 'plan', todos }] : [];
  }],
]);

// ─── Codex shell output ─────────────────────────────────────────────────────

type CodexShellOutput = {
  output: string;
  /** Set when the command has exited; `undefined` while it is still running. */
  exitCode?: number;
  /** Present while the command runs in the background under this cell id. */
  runningCellId?: string;
  truncated: boolean;
};

/**
 * Strips the two nested envelopes Codex wraps shell output in.
 *
 * The outer one reports on the sandbox *script* (`Script completed`, its wall
 * time, and `Output:`); the inner one reports on the *command* (`Exit code`,
 * its own wall time, an optional line count). Neither is useful in a chat
 * transcript, but the exit code decides whether the row is shown as failed, so
 * it is lifted out before the text is discarded.
 *
 * Exported for tests.
 */
export function cleanCodexShellOutput(rawOutput: string): CodexShellOutput {
  let output = rawOutput;
  let exitCode: number | undefined;
  let runningCellId: string | undefined;
  let truncated = false;

  const runningMatch = /^Script running with cell ID\s+(\S+)[^\n]*\n?/i.exec(output);
  if (runningMatch) {
    runningCellId = runningMatch[1];
    output = output.slice(runningMatch[0].length);
  } else {
    output = output.replace(/^Script (?:completed|failed)[^\n]*\n?/i, '');
  }

  output = output.replace(/^Wall time[^\n]*\n?/i, '');
  output = output.replace(/^Output:\s*\n?/i, '');
  output = output.replace(/^Script error:\s*\n?/i, '');

  const truncationMatch = /^Warning: truncated output[^\n]*\n(?:Total output lines:[^\n]*\n)?\n?/i.exec(output);
  if (truncationMatch) {
    truncated = true;
    output = output.slice(truncationMatch[0].length);
    output = output.replace(/^Script error:\s*\n?/i, '');
  }

  const exitCodeMatch = /^Exit code:\s*(-?\d+)[^\n]*\n?/i.exec(output);
  if (exitCodeMatch) {
    exitCode = Number.parseInt(exitCodeMatch[1], 10);
    output = output.slice(exitCodeMatch[0].length);
    output = output.replace(/^Wall time:[^\n]*\n?/i, '');
    output = output.replace(/^Total output lines:[^\n]*\n?/i, '');
    output = output.replace(/^Output:\s*\n?/i, '');
  }

  return { output, exitCode, runningCellId, truncated };
}

/**
 * `write_stdin` answers with a JSON envelope rather than plain text. Only its
 * `output` and `exit_code` matter to a reader.
 */
function readCodexStdinOutput(rawOutput: string): CodexShellOutput | null {
  const trimmed = rawOutput.trim();
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart === -1) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed.slice(jsonStart)) as AnyRecord;
    if (typeof parsed.output !== 'string') {
      return null;
    }
    return {
      output: parsed.output,
      exitCode: typeof parsed.exit_code === 'number' ? parsed.exit_code : undefined,
      truncated: false,
    };
  } catch {
    return null;
  }
}

// ─── Unified patches ────────────────────────────────────────────────────────

type CodexFileChange = {
  filePath: string;
  /** `add` and `delete` are rendered as a whole-file write/removal. */
  changeType: 'add' | 'update' | 'delete';
  oldText: string;
  newText: string;
};

/**
 * Rebuilds the before/after text of one unified diff.
 *
 * Only the hunks are available — never the whole file — so the reconstruction
 * keeps context lines in both sides and drops hunk headers. Feeding that pair
 * to the frontend's line differ reproduces exactly the additions, removals and
 * surrounding context the patch described, which is what Claude's `Edit` rows
 * already show.
 *
 * Exported for tests.
 */
export function unifiedDiffToTexts(unifiedDiff: string): { oldText: string; newText: string } {
  const oldLines: string[] = [];
  const newLines: string[] = [];

  for (const line of unifiedDiff.split('\n')) {
    if (line.startsWith('@@') || line.startsWith('\\ No newline')) {
      continue;
    }
    if (line.startsWith('+')) {
      newLines.push(line.slice(1));
      continue;
    }
    if (line.startsWith('-')) {
      oldLines.push(line.slice(1));
      continue;
    }
    const contextLine = line.startsWith(' ') ? line.slice(1) : line;
    oldLines.push(contextLine);
    newLines.push(contextLine);
  }

  // A unified diff ends with a newline, which would otherwise reconstruct as a
  // phantom trailing blank line on both sides.
  if (oldLines[oldLines.length - 1] === '' && newLines[newLines.length - 1] === '') {
    oldLines.pop();
    newLines.pop();
  }

  return { oldText: oldLines.join('\n'), newText: newLines.join('\n') };
}

/**
 * Splits a `*** Begin Patch` body into one change per file.
 *
 * Exported for tests.
 */
export function parseCodexPatch(patch: string): CodexFileChange[] {
  const changes: CodexFileChange[] = [];
  const lines = patch.split('\n');
  let current: { filePath: string; changeType: CodexFileChange['changeType']; body: string[] } | null = null;

  const flush = () => {
    if (!current) {
      return;
    }
    const { oldText, newText } = unifiedDiffToTexts(current.body.join('\n'));
    changes.push({
      filePath: current.filePath,
      changeType: current.changeType,
      oldText: current.changeType === 'add' ? '' : oldText,
      newText: current.changeType === 'delete' ? '' : newText,
    });
    current = null;
  };

  for (const line of lines) {
    const fileHeader = /^\*\*\* (Add|Update|Delete) File:\s*(.+)$/.exec(line);
    if (fileHeader) {
      flush();
      const changeType = fileHeader[1].toLowerCase() as CodexFileChange['changeType'];
      current = { filePath: fileHeader[2].trim(), changeType, body: [] };
      continue;
    }

    if (line.startsWith('*** ')) {
      // `*** Begin Patch`, `*** End Patch`, `*** Move to:` — never diff content.
      continue;
    }

    current?.body.push(line);
  }

  flush();
  return changes;
}

/** Converts a `patch_apply_end` change map into the same per-file shape. */
function readPatchApplyChanges(changes: unknown): CodexFileChange[] {
  const record = readObjectRecord(changes);
  if (!record) {
    return [];
  }

  const parsed: CodexFileChange[] = [];
  for (const [filePath, rawChange] of Object.entries(record)) {
    const change = readObjectRecord(rawChange);
    if (!change) {
      continue;
    }
    const changeType = change.type === 'add' || change.type === 'delete' ? change.type : 'update';
    const { oldText, newText } = unifiedDiffToTexts(
      typeof change.unified_diff === 'string' ? change.unified_diff : '',
    );
    parsed.push({
      filePath,
      changeType,
      oldText: changeType === 'add' ? '' : oldText,
      newText: changeType === 'delete' ? '' : newText,
    });
  }

  return parsed;
}

/** Maps a file change onto the tool the frontend already renders diffs for. */
function fileChangeToToolMessage(change: CodexFileChange, timestamp: string, toolCallId: string): AnyRecord {
  const toolName = change.changeType === 'add' ? 'Write' : 'Edit';
  return {
    type: 'tool_use',
    timestamp,
    toolName,
    toolInput: JSON.stringify({
      file_path: change.filePath,
      old_string: change.oldText,
      new_string: change.newText,
      ...(change.changeType === 'delete' ? { deleted: true } : {}),
    }),
    toolCallId,
  };
}

/** Reads the `file_path` back out of a rendered file-change row. */
function readRowFilePath(row: AnyRecord): string {
  try {
    return String((JSON.parse(String(row.toolInput ?? '{}')) as AnyRecord).file_path ?? '');
  } catch {
    return '';
  }
}

/**
 * Rewrites the rows reconstructed from a patch call's input with the
 * authoritative diffs Codex reports once the patch has been applied.
 *
 * Rows are matched by path, never by position: `patch_apply_end` reports the
 * touched files in map order, which does not follow the order they appeared in
 * the patch body. Rows whose file the report does not mention are dropped
 * rather than left behind claiming an edit that never happened.
 */
function rewritePatchRows(
  rows: AnyRecord[],
  changes: CodexFileChange[],
  callId: string,
  messages: AnyRecord[],
): void {
  const rowsByPath = new Map<string, AnyRecord>();
  for (const row of rows) {
    rowsByPath.set(readRowFilePath(row), row);
  }

  const keptRows: AnyRecord[] = [];
  for (const [index, change] of changes.entries()) {
    const replacement = fileChangeToToolMessage(change, String(rows[0]?.timestamp ?? ''), `${callId}#${index}`);
    const existing = rowsByPath.get(change.filePath);
    if (existing) {
      existing.toolName = replacement.toolName;
      existing.toolInput = replacement.toolInput;
      keptRows.push(existing);
      rowsByPath.delete(change.filePath);
      continue;
    }

    replacement.timestamp = rows[0]?.timestamp ?? replacement.timestamp;
    keptRows.push(replacement);
    messages.push(replacement);
  }

  for (const surplus of rowsByPath.values()) {
    const position = messages.indexOf(surplus);
    if (position !== -1) {
      messages.splice(position, 1);
    }
  }

  rows.splice(0, rows.length, ...keptRows);
}

// ─── Subagents ──────────────────────────────────────────────────────────────

type CodexSubagentRecord = {
  toolCallId: string;
  message: AnyRecord;
  /** The label on the `Task` row, kept here so it need not be parsed back out of the row's JSON input. */
  description: string;
  agentPath?: string;
  agentThreadId?: string;
  isComplete: boolean;
};

function parseCodexSubagentMessage(payload: AnyRecord): {
  author: string;
  messageType: string;
  result: string;
} | null {
  const text = extractCodexTextContent(payload.content);
  const header = /Message Type:\s*([^\r\n]+)[\s\S]*?Sender:\s*([^\r\n]+)[\s\S]*?Payload:\s*\r?\n([\s\S]*)/i.exec(text);
  const author = readNonEmptyString(payload.author) || header?.[2]?.trim();
  if (!author) {
    return null;
  }

  return {
    author,
    messageType: header?.[1]?.trim().toUpperCase() || 'MESSAGE',
    result: header?.[3]?.trim() || '',
  };
}

/**
 * Codex names a spawned agent's rollout file `rollout-<timestamp>-<threadId>`
 * and writes it next to the parent's. Look there first, then widen to the
 * enclosing day/month directories so a run that crosses midnight still
 * resolves, and give up rather than walking the whole archive.
 */
async function findCodexSubagentRollout(
  parentFilePath: string,
  agentThreadId: string,
): Promise<string | null> {
  const suffix = `-${agentThreadId}.jsonl`;
  let directory = path.dirname(parentFilePath);

  for (let level = 0; level <= SUBAGENT_LOOKUP_PARENT_LEVELS; level += 1) {
    const match = await findFileWithSuffix(directory, suffix, level === 0 ? 0 : level);
    if (match) {
      return match;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      break;
    }
    directory = parent;
  }

  return null;
}

/** Depth-limited search for a file whose name ends with `suffix`. */
async function findFileWithSuffix(directory: string, suffix: string, depth: number): Promise<string | null> {
  let entries;
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }

  const subdirectories: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      subdirectories.push(path.join(directory, entry.name));
      continue;
    }
    if (entry.name.endsWith(suffix)) {
      return path.join(directory, entry.name);
    }
  }

  if (depth <= 0) {
    return null;
  }

  for (const subdirectory of subdirectories) {
    const match = await findFileWithSuffix(subdirectory, suffix, depth - 1);
    if (match) {
      return match;
    }
  }

  return null;
}

type CodexSubagentTranscript = {
  activity: SubagentActivity[];
  nickname?: string;
  agentPath?: string;
  model?: string;
};

/**
 * Flattens a spawned agent's own rollout into the shared activity timeline.
 *
 * The subagent's transcript is the same format as the parent's, so its shell
 * and patch calls go through the same translation and end up rendered by the
 * same components as the main thread's.
 */
async function readCodexSubagentTranscript(filePath: string): Promise<CodexSubagentTranscript> {
  const reader: CodexSubagentReader = { transcript: { activity: [] }, pendingResults: new Map() };
  for await (const line of readFileLines(filePath)) {
    const row = parseCodexRolloutRow(line);
    if (row) {
      SUBAGENT_ROW_HANDLERS.get(row.entry.type)?.(reader, row.entry, row.payload);
    }
  }

  return reader.transcript;
}

/** The transcript being built, plus each call's row that is still waiting for its output. */
type CodexSubagentReader = {
  transcript: CodexSubagentTranscript;
  pendingResults: Map<string, SubagentActivity>;
};

type CodexSubagentResponseHandler = (reader: CodexSubagentReader, payload: AnyRecord, timestamp?: string) => void;

const readSubagentToolCall: CodexSubagentResponseHandler = ({ transcript, pendingResults }, payload, timestamp) => {
  const callId = readNonEmptyString(payload.call_id) ?? generateMessageId('codex-subagent-call');
  for (const child of translateCodexToolCall(payload, callId)) {
    const record: SubagentActivity = { ...child, timestamp };
    transcript.activity.push(record);
    pendingResults.set(callId, record);
  }
};

const readSubagentToolOutput: CodexSubagentResponseHandler = ({ pendingResults }, payload) => {
  const target = pendingResults.get(readNonEmptyString(payload.call_id) ?? '');
  if (!target) {
    return;
  }
  const cleaned = cleanCodexShellOutput(extractCodexToolOutput(payload.output));
  target.toolResult = { content: cleaned.output, isError: isFailedExit(cleaned) };
};

/** The `response_item` rows a subagent timeline shows, by payload type. */
const SUBAGENT_RESPONSE_HANDLERS = new Map<string, CodexSubagentResponseHandler>([
  ['message', ({ transcript }, payload, timestamp) => {
    const content = payload.role === 'assistant' ? extractCodexTextContent(payload.content).trim() : '';
    if (content) {
      transcript.activity.push({ kind: 'text', content, timestamp });
    }
  }],
  ['reasoning', ({ transcript }, payload, timestamp) => {
    const summary = readCodexReasoningSummary(payload);
    if (summary.trim()) {
      transcript.activity.push({ kind: 'thinking', content: summary, timestamp });
    }
  }],
  ['function_call', readSubagentToolCall],
  ['custom_tool_call', readSubagentToolCall],
  ['function_call_output', readSubagentToolOutput],
  ['custom_tool_call_output', readSubagentToolOutput],
]);

/** The subagent rollout rows that carry anything the timeline shows, by entry type. */
const SUBAGENT_ROW_HANDLERS = new Map<string, (reader: CodexSubagentReader, entry: AnyRecord, payload: AnyRecord) => void>([
  ['session_meta', ({ transcript }, _entry, payload) => {
    // A resumed rollout writes a second, sparser session_meta; assigning
    // unconditionally would erase the identity the first one carried.
    transcript.nickname = readNonEmptyString(payload.agent_nickname) ?? transcript.nickname;
    transcript.agentPath = readNonEmptyString(payload.agent_path) ?? transcript.agentPath;
  }],
  ['turn_context', ({ transcript }, _entry, payload) => {
    transcript.model = readNonEmptyString(payload.model) ?? transcript.model;
  }],
  ['response_item', (reader, entry, payload) => {
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : undefined;
    SUBAGENT_RESPONSE_HANDLERS.get(payload.type)?.(reader, payload, timestamp);
  }],
]);

/** The text of a `reasoning` item's summary parts, one part per line. */
function readCodexReasoningSummary(payload: AnyRecord): string {
  return Array.isArray(payload.summary)
    ? payload.summary.map((item: AnyRecord) => item?.text).filter(Boolean).join('\n')
    : '';
}

/** A command failed when it exited with a code other than zero; a running one has no code yet. */
function isFailedExit(output: CodexShellOutput): boolean {
  return output.exitCode !== undefined && output.exitCode !== 0;
}

/**
 * Translates one persisted Codex tool call into the canonical tool rows the
 * transcript renders. Most calls produce exactly one row; a patch produces one
 * per file it touched.
 *
 * Shared by the main thread and by subagent transcripts so a subagent's shell
 * command looks identical to the parent's.
 */
function translateCodexToolCall(payload: AnyRecord, callId: string): SubagentActivity[] {
  const name = readNonEmptyString(payload.name) ?? 'tool';
  const translate = CODEX_TOOL_ACTIVITY_TRANSLATORS.get(name) ?? translateGenericToolCall;
  return translate(readCodexToolInput(payload), callId, name);
}

type CodexToolActivityTranslator = (rawInput: unknown, callId: string, name: string) => SubagentActivity[];

const translateGenericToolCall: CodexToolActivityTranslator = (rawInput, callId, name) =>
  [toolActivity(callId, humanizeCodexToolName(name), rawInput)];

const translateShellCall: CodexToolActivityTranslator = (rawInput, callId) =>
  [toolActivity(callId, 'Bash', { command: readCodexShellCommand(rawInput) })];

/** Tool calls that render as something other than a generic row, by tool name. */
const CODEX_TOOL_ACTIVITY_TRANSLATORS = new Map<string, CodexToolActivityTranslator>([
  ['exec', (rawInput, callId) => {
    const rows = parseCodexExecScript(rawInput).flatMap((operation) => execOperationActivities(operation, callId));
    // A script with nothing recognizable in it reads as the code it is.
    return rows.length > 0 ? rows : translateGenericToolCall(rawInput, callId, 'exec');
  }],
  ['shell_command', translateShellCall],
  ['exec_command', translateShellCall],
  ['apply_patch', (rawInput, callId) => patchActivities(String(rawInput ?? ''), callId)],
  ['update_plan', (rawInput, callId) => [toolActivity(callId, 'TodoWrite', readCodexPlanInput(rawInput))]],
]);

/**
 * The rows each exec-script operation adds to a subagent timeline. A stdin
 * poll only continues a command already shown, and a subagent's plan is not
 * drawn, so neither adds a row.
 */
const EXEC_OPERATION_ACTIVITIES: {
  [Kind in CodexExecOperation['kind']]: (operation: Extract<CodexExecOperation, { kind: Kind }>, callId: string) => SubagentActivity[];
} = {
  shell: (operation, callId) =>
    [toolActivity(callId, 'Bash', { command: operation.command, description: operation.justification })],
  patch: (operation, callId) => patchActivities(operation.patch, callId),
  search: (operation, callId) => [toolActivity(callId, 'WebSearch', { query: operation.queries.join(' | ') })],
  stdin: () => [],
  plan: () => [],
};

function execOperationActivities(operation: CodexExecOperation, callId: string): SubagentActivity[] {
  const translate = EXEC_OPERATION_ACTIVITIES[operation.kind] as (
    operation: CodexExecOperation,
    callId: string,
  ) => SubagentActivity[];
  return translate(operation, callId);
}

function patchActivities(patch: string, callId: string): SubagentActivity[] {
  return parseCodexPatch(patch).map((change) => toolActivity(callId, change.changeType === 'add' ? 'Write' : 'Edit', {
    file_path: change.filePath,
    old_string: change.oldText,
    new_string: change.newText,
  }));
}

function toolActivity(toolId: string, toolName: string, toolInput: unknown): SubagentActivity {
  return { kind: 'tool', toolId, toolName, toolInput };
}

/** Custom tools carry their raw `input`; function tools carry JSON `arguments`. */
function readCodexToolInput(payload: AnyRecord): unknown {
  return payload.type === 'custom_tool_call' ? payload.input : payload.arguments;
}

/** The command a `shell_command` / `exec_command` call ran; input that is not JSON is the command itself. */
function readCodexShellCommand(rawInput: unknown): string {
  try {
    const args = JSON.parse(String(rawInput || '{}')) as AnyRecord;
    return String(args.command ?? args.cmd ?? '');
  } catch {
    return String(rawInput ?? '');
  }
}

/**
 * Converts Codex's `update_plan` steps into the todo shape Claude's
 * `TodoWrite` already uses, so one renderer covers both providers.
 */
function readCodexPlanInput(rawArguments: unknown): AnyRecord {
  const steps = parseCodexArguments(rawArguments)?.plan;
  return {
    todos: (Array.isArray(steps) ? steps : []).map((step: AnyRecord) => ({
      content: typeof step?.step === 'string' ? step.step : String(step?.content ?? ''),
      status: typeof step?.status === 'string' ? step.status : 'pending',
    })),
  };
}

/** Parses a tool call's JSON arguments; anything that is not a JSON object reads as none. */
function parseCodexArguments(rawInput: unknown): AnyRecord | null {
  try {
    return readObjectRecord(JSON.parse(String(rawInput || '{}')));
  } catch {
    return null;
  }
}

function humanizeCodexToolName(toolName: string): string {
  return toolName
    .replace(/__/g, ' ')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

// ─── Transcript reader ──────────────────────────────────────────────────────

/**
 * Reads one Codex rollout file and produces the compact per-message records
 * `normalizeCodexHistoryEntry` turns into `NormalizedMessage`s.
 */
async function getCodexSessionMessages(sessionId: string): Promise<CodexHistoryResult> {
  const sessionFilePath = sessionsDb.getSessionById(sessionId)?.jsonl_path;

  if (!sessionFilePath) {
    console.warn(`Codex session file not found for session ${sessionId}`);
    return { messages: [], total: 0, hasMore: false };
  }

  const state = new CodexHistoryState();
  for await (const line of readCodexRolloutLines(sessionFilePath)) {
    const row = parseCodexRolloutRow(line);
    if (!row) {
      continue;
    }
    const { entry, payload } = row;
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString();
    // Every row, before dispatch: a turn is opened and closed by rows that
    // produce no transcript entry of their own.
    state.turns.observe(entry.type, payload);
    CODEX_ROW_HANDLERS.get(entry.type)?.get(payload.type)?.(state, payload, timestamp);
  }

  const { messages } = state;
  // Every file row needs a result or the UI shows it as still running. The
  // patch outcome is known only after `patch_apply_end` (which may never
  // arrive), so results are emitted once the whole file has been read.
  for (const group of state.patchGroups.values()) {
    messages.push(...patchGroupResults(group));
  }

  await attachCodexSubagentTranscripts(sessionFilePath, state.subagentsByCallId);

  // A rollback is recorded after the turns it retires, so a prompt can be
  // anchored and then retired later in the same file. Its rows still render —
  // they are what the conversation looked like — but the turn is gone from the
  // thread, so the anchor goes with it and the message loses its pencil.
  for (const message of messages) {
    if (typeof message.turnId === 'string' && state.turns.isRolledBack(message.turnId)) {
      delete message.turnId;
    }
  }

  messages.sort((a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime());
  return { messages, tokenUsage: state.tokenUsage ?? undefined };
}

/**
 * The file rows one patch call produced, so the authoritative
 * `patch_apply_end` diffs can replace what was reconstructed from the call
 * input, and so every row gets exactly one result.
 */
type CodexPatchGroup = {
  callId: string;
  rows: AnyRecord[];
  timestamp: string;
  success?: boolean;
  failure?: string;
};

type CodexPatchOutcome = Pick<CodexPatchGroup, 'success' | 'failure'>;

/**
 * Everything reading one rollout accumulates. Codex spreads a single tool call
 * over several rows — the call, out-of-band events, one or more outputs — so
 * pairing them takes state that outlives a row, and all of it lives here.
 */
class CodexHistoryState {
  readonly messages: AnyRecord[] = [];
  tokenUsage: AnyRecord | null = null;
  readonly turns = createCodexTurnTracker();
  /** Turns whose prompt already carries the anchor, so only the first does. */
  private readonly anchoredTurnIds = new Set<string>();
  /** Call ids whose orchestration wrapper must never reach the transcript. */
  readonly ignoredToolCallIds = new Set<string>();
  /** Calls that own a shell row, so their output can be routed back. */
  readonly shellCallIds = new Set<string>();
  readonly patchGroups = new Map<string, CodexPatchGroup>();
  /** Patch call awaiting its out-of-band `patch_apply_end` report. */
  pendingPatchCallId: string | null = null;
  readonly execCallByCellId = new Map<string, string>();
  readonly waitCallToExecCall = new Map<string, string>();
  readonly pendingExecOutput = new Map<string, string>();
  private readonly completedCallIds = new Set<string>();
  /** Newest still-running exec call, for `write_stdin` polls that carry no cell id. */
  runningExecCallId: string | null = null;
  readonly subagentsByCallId = new Map<string, CodexSubagentRecord>();
  readonly subagentsByPath = new Map<string, CodexSubagentRecord>();

  /** Emits a tool_result row unless the call already produced one. */
  pushToolResult(callId: string, timestamp: string, output: string, isError: boolean): void {
    if (this.completedCallIds.has(callId)) {
      return;
    }
    this.completedCallIds.add(callId);
    this.messages.push({ type: 'tool_result', timestamp, toolCallId: callId, output, isError });
  }

  /**
   * Only the first prompt of a turn is anchored. A turn can hold more than
   * one — a follow-up queued while the turn was running is written into it —
   * and the cut is per turn, so anchoring the second would quietly take the
   * first with it when the user edited only the second.
   */
  anchorFirstPrompt(turnId: string | undefined): { turnId?: string } {
    if (!turnId || this.anchoredTurnIds.has(turnId)) {
      return {};
    }
    this.anchoredTurnIds.add(turnId);
    return { turnId };
  }

  /** Adds a patch call's file rows; their results are written once the whole file is read. */
  addPatchRows(callId: string, rows: AnyRecord[], timestamp: string, outcome?: CodexPatchOutcome): void {
    this.messages.push(...rows);
    this.patchGroups.set(callId, { callId, rows, timestamp, ...outcome });
  }

  /** Adds the `Task` row a subagent's timeline hangs off, and tracks the subagent by its call id. */
  addSubagent(callId: string, timestamp: string, description: string, prompt?: string): CodexSubagentRecord {
    // No `subagent_type`: Codex has no agent presets, and naming the provider
    // there would render as "Codex / Codex" in the transcript.
    const message = {
      uuid: callId,
      ...toolUseRow(timestamp, 'Task', JSON.stringify({ description, ...(prompt ? { prompt } : {}) }), callId),
    };
    this.messages.push(message);
    const subagent: CodexSubagentRecord = { toolCallId: callId, message, description, isComplete: false };
    this.subagentsByCallId.set(callId, subagent);
    return subagent;
  }

  linkSubagentPath(subagent: CodexSubagentRecord, agentPath: string | undefined): void {
    if (!agentPath) {
      return;
    }
    subagent.agentPath = agentPath;
    this.subagentsByPath.set(agentPath, subagent);
  }
}

type CodexRowHandler = (state: CodexHistoryState, payload: AnyRecord, timestamp: string) => void;

/** `event_msg` rows that put anything in the transcript, by payload type. */
const CODEX_EVENT_HANDLERS = new Map<string, CodexRowHandler>([
  ['token_count', readTokenUsage],
  ['sub_agent_activity', readSubagentActivity],
  ['patch_apply_end', readPatchReport],
  ['turn_aborted', (state, payload, timestamp) => {
    const reason = payload.reason === 'interrupted' ? 'Turn interrupted' : `Turn aborted (${String(payload.reason ?? 'unknown')})`;
    state.messages.push({ type: 'status_note', timestamp, content: reason });
  }],
  ['context_compacted', (state, _payload, timestamp) => {
    state.messages.push({ type: 'status_note', timestamp, content: 'Context compacted' });
  }],
  ['item_completed', readTypedUserPrompt],
  ['user_message', readLegacyUserPrompt],
]);

/** `response_item` rows that put anything in the transcript, by payload type. */
const CODEX_RESPONSE_HANDLERS = new Map<string, CodexRowHandler>([
  ['message', readAssistantMessage],
  ['reasoning', (state, payload, timestamp) => {
    const summaryText = readCodexReasoningSummary(payload);
    if (summaryText.trim()) {
      state.messages.push({ type: 'thinking', timestamp, message: { role: 'assistant', content: summaryText } });
    }
  }],
  ['web_search_call', readWebSearchCall],
  ['agent_message', readSubagentAnswer],
  ['function_call', readToolCall],
  ['custom_tool_call', readToolCall],
  ['function_call_output', readToolOutput],
  ['custom_tool_call_output', readToolOutput],
]);

/** Rollout rows by entry type, then by payload type. */
const CODEX_ROW_HANDLERS = new Map([
  ['event_msg', CODEX_EVENT_HANDLERS],
  ['response_item', CODEX_RESPONSE_HANDLERS],
]);

function toolUseRow(timestamp: string, toolName: string, toolInput: unknown, toolCallId: string): AnyRecord {
  return { type: 'tool_use', timestamp, toolName, toolInput, toolCallId };
}

/** Closes a row whose call has no output of its own to show. */
function emptyToolResult(timestamp: string, toolCallId: string): AnyRecord {
  return { type: 'tool_result', timestamp, toolCallId, output: '' };
}

function patchGroupResults(group: CodexPatchGroup): AnyRecord[] {
  const failed = group.success === false;
  return group.rows.map((row) => ({
    type: 'tool_result',
    timestamp: group.timestamp,
    toolCallId: row.toolCallId,
    output: failed ? (group.failure || 'Patch failed') : '',
    isError: failed,
  }));
}

// ── event_msg ───────────────────────────────────────────────────────────────

function readTokenUsage(state: CodexHistoryState, payload: AnyRecord): void {
  const info = payload.info as AnyRecord | undefined;
  const usage = info?.total_token_usage as AnyRecord | undefined;
  if (usage) {
    state.tokenUsage = { used: usage.total_tokens || 0, total: info?.model_context_window || 200000 };
  }
}

function readSubagentActivity(state: CodexHistoryState, payload: AnyRecord): void {
  const eventId = readNonEmptyString(payload.event_id);
  const subagent = eventId ? state.subagentsByCallId.get(eventId) : undefined;
  if (payload.kind !== 'started' || !subagent) {
    return;
  }
  subagent.agentThreadId = readNonEmptyString(payload.agent_thread_id) ?? subagent.agentThreadId;
  state.linkSubagentPath(subagent, readNonEmptyString(payload.agent_path));
}

/**
 * Codex reports the applied patch out of band, and it is the only place the
 * real unified diffs appear. It always arrives before the call's own output,
 * so the rows reconstructed from the call input are rewritten here rather
 * than duplicated.
 */
function readPatchReport(state: CodexHistoryState, payload: AnyRecord, timestamp: string): void {
  const callId = readNonEmptyString(payload.call_id);
  if (!callId) {
    return;
  }
  const changes = readPatchApplyChanges(payload.changes);
  const outcome = { success: payload.success !== false, failure: String(payload.stderr || payload.stdout || '') };
  // A patch applied from inside an `exec` script is reported under a
  // synthetic id that does not match the script's call id, so fall back to
  // the patch call that is still in flight.
  const group = state.patchGroups.get(callId)
    ?? (state.pendingPatchCallId ? state.patchGroups.get(state.pendingPatchCallId) : undefined);
  if (group) {
    rewritePatchRows(group.rows, changes, group.callId, state.messages);
    Object.assign(group, outcome);
    state.pendingPatchCallId = null;
  } else if (changes.length > 0) {
    // A resumed thread can replay the result of a patch whose call is not in
    // this file; the rows still belong in the transcript.
    const rows = changes.map((change, index) => fileChangeToToolMessage(change, timestamp, `${callId}#${index}`));
    state.addPatchRows(callId, rows, timestamp, outcome);
  }
}

/**
 * Paginated rollouts carry user prompts as `item_completed` / `UserMessage`;
 * wire `response_item` user rows are internal, not prompts.
 */
function readTypedUserPrompt(state: CodexHistoryState, payload: AnyRecord, timestamp: string): void {
  const item = readObjectRecord(payload.item);
  if (item?.type !== 'UserMessage') {
    return;
  }
  const content = extractCodexTextContent(item.content);
  const images = extractCodexTypedUserImages(item.content);
  if (!content.trim() && !images?.length) {
    return;
  }
  state.messages.push({
    type: 'user',
    timestamp,
    message: { role: 'user', content },
    ...(images ? { images } : {}),
    ...state.anchorFirstPrompt(readNonEmptyString(payload.turn_id) ?? state.turns.getCurrentTurnId()),
  });
}

function readLegacyUserPrompt(state: CodexHistoryState, payload: AnyRecord, timestamp: string): void {
  if (!isVisibleCodexUserMessage(payload)) {
    return;
  }
  state.messages.push({
    type: 'user',
    timestamp,
    message: { role: 'user', content: payload.message },
    images: extractCodexUserImages(payload),
    ...state.anchorFirstPrompt(state.turns.getCurrentTurnId()),
  });
}

// ── response_item ───────────────────────────────────────────────────────────

function readAssistantMessage(state: CodexHistoryState, payload: AnyRecord, timestamp: string): void {
  if (payload.role !== 'assistant') {
    return;
  }
  const cited = readCodexMemoryCitations(extractCodexTextContent(payload.content));
  if (!cited.text.trim()) {
    return;
  }

  const proposedPlan = readCodexProposedPlan(cited.text);
  if (!proposedPlan) {
    state.messages.push({
      type: 'assistant',
      timestamp,
      message: { role: 'assistant', content: cited.text },
      memoryCitations: cited.memoryCitations,
    });
    return;
  }

  const planCallId = readNonEmptyString(payload.id) ?? generateMessageId('codex-plan');
  state.messages.push(
    {
      ...toolUseRow(timestamp, 'ExitPlanMode', JSON.stringify({ plan: proposedPlan }), planCallId),
      memoryCitations: cited.memoryCitations,
    },
    emptyToolResult(timestamp, planCallId),
  );
}

function readWebSearchCall(state: CodexHistoryState, payload: AnyRecord, timestamp: string): void {
  const query = readNonEmptyString(readObjectRecord(payload.action)?.query);
  if (query) {
    const callId = readNonEmptyString(payload.id) ?? generateMessageId('codex-search');
    state.messages.push(toolUseRow(timestamp, 'WebSearch', JSON.stringify({ query }), callId));
  }
}

function readSubagentAnswer(state: CodexHistoryState, payload: AnyRecord, timestamp: string): void {
  const answer = parseCodexSubagentMessage(payload);
  if (!answer || answer.messageType !== 'FINAL_ANSWER' || !answer.result) {
    return;
  }

  const subagent = state.subagentsByPath.get(answer.author) ?? adoptReplayedSubagent(state, payload, answer.author, timestamp);
  if (!subagent.isComplete) {
    state.messages.push({ type: 'tool_result', timestamp, toolCallId: subagent.toolCallId, output: answer.result });
    subagent.isComplete = true;
  }
}

/**
 * A resumed thread can replay an answer whose spawn call is not in this file.
 * Synthesize the container so the answer still has a home.
 */
function adoptReplayedSubagent(
  state: CodexHistoryState,
  payload: AnyRecord,
  author: string,
  timestamp: string,
): CodexSubagentRecord {
  const callId = readNonEmptyString(payload.id) ?? generateMessageId('codex-subagent');
  const taskName = author.split('/').filter(Boolean).pop() || 'agent';
  const subagent = state.addSubagent(callId, timestamp, humanizeCodexToolName(taskName));
  state.linkSubagentPath(subagent, author);
  return subagent;
}

/** One `function_call` / `custom_tool_call` row, as every tool handler reads it. */
type CodexToolCall = { name: string; callId: string; rawInput: unknown; timestamp: string };
type CodexToolCallHandler = (state: CodexHistoryState, call: CodexToolCall) => void;

/** Tool calls that need more than a generic row, by tool name. */
const CODEX_TOOL_CALL_HANDLERS = new Map<string, CodexToolCallHandler>([
  ['spawn_agent', readSpawnAgentCall],
  ['wait', readWaitCall],
  ...['followup_task', 'interrupt_agent', 'list_agents', 'send_message', 'wait_agent']
    .map((name) => [name, ignoreToolCall] as const),
  ['update_plan', (state, { callId, rawInput, timestamp }) => {
    state.messages.push(toolUseRow(timestamp, 'TodoWrite', JSON.stringify(readCodexPlanInput(rawInput)), callId));
  }],
  ['exec', readExecCall],
  ['apply_patch', readApplyPatchCall],
  ['shell_command', readShellCall],
  ['exec_command', readShellCall],
]);

function readToolCall(state: CodexHistoryState, payload: AnyRecord, timestamp: string): void {
  const call: CodexToolCall = {
    name: readNonEmptyString(payload.name) ?? 'tool',
    callId: readNonEmptyString(payload.call_id) ?? generateMessageId('codex-call'),
    rawInput: readCodexToolInput(payload),
    timestamp,
  };
  (CODEX_TOOL_CALL_HANDLERS.get(call.name) ?? pushGenericToolCall)(state, call);
}

function pushGenericToolCall(state: CodexHistoryState, { name, callId, rawInput, timestamp }: CodexToolCall): void {
  state.messages.push(toolUseRow(timestamp, name, rawInput, callId));
}

/** Collaboration controls and orchestration waits are machinery, not work the user asked for. */
function ignoreToolCall(state: CodexHistoryState, { callId }: CodexToolCall): void {
  state.ignoredToolCallIds.add(callId);
}

function readSpawnAgentCall(state: CodexHistoryState, call: CodexToolCall): void {
  // A malformed payload still gets its row; the activity event supplies the
  // canonical agent path.
  const args = parseCodexArguments(call.rawInput);
  // `message` is an encrypted transport blob on collaboration spawns — only
  // surface it when it is readable prompt text.
  const message = readNonEmptyString(args?.message);
  const prompt = message && !/^gAAAAA/.test(message) ? message : undefined;
  const description = humanizeCodexToolName(readNonEmptyString(args?.task_name) ?? 'agent');
  state.addSubagent(call.callId, call.timestamp, description, prompt);
  ignoreToolCall(state, call);
}

function readWaitCall(state: CodexHistoryState, call: CodexToolCall): void {
  // The wait is suppressed even when its payload is malformed.
  const execCallId = state.execCallByCellId.get(String(parseCodexArguments(call.rawInput)?.cell_id || ''));
  if (execCallId) {
    state.waitCallToExecCall.set(call.callId, execCallId);
  }
  ignoreToolCall(state, call);
}

function readExecCall(state: CodexHistoryState, call: CodexToolCall): void {
  const operations = parseCodexExecScript(call.rawInput);
  if (operations.length === 0) {
    // An unrecognized wrapper is shown as-is rather than mislabelled as a
    // shell command, so a new Codex tool degrades to a readable code block
    // instead of a wrong one.
    state.messages.push(toolUseRow(call.timestamp, 'exec', call.rawInput, call.callId));
    return;
  }

  const shellCommands = operations.filter((operation) => operation.kind === 'shell');
  // A bare stdin poll continues whatever command is still running; it is a
  // continuation, not an action of its own.
  if (shellCommands.length === 0 && operations.some((operation) => operation.kind === 'stdin')) {
    ignoreToolCall(state, call);
    if (state.runningExecCallId) {
      state.waitCallToExecCall.set(call.callId, state.runningExecCallId);
    }
    return;
  }

  pushExecRows(state, call, operations, shellCommands);
}

/**
 * Adds one row per thing an exec script did. The call has exactly one output,
 * so whichever row represents the work it did keeps the call id and receives
 * that output. Extra rows get suffixed ids and are resolved by their own
 * bookkeeping.
 */
function pushExecRows(
  state: CodexHistoryState,
  { callId, timestamp }: CodexToolCall,
  operations: CodexExecOperation[],
  shellCommands: Array<Extract<CodexExecOperation, { kind: 'shell' }>>,
): void {
  const { messages } = state;
  let outputOwnerAssigned = false;
  const nextRowId = () => {
    if (!outputOwnerAssigned) {
      outputOwnerAssigned = true;
      return callId;
    }
    return `${callId}~${messages.length}`;
  };

  if (shellCommands.length > 0) {
    messages.push(toolUseRow(timestamp, 'Bash', JSON.stringify({
      command: shellCommands.map((operation) => operation.command).join('\n'),
      description: shellCommands.find((operation) => operation.justification)?.justification,
    }), nextRowId()));
    state.shellCallIds.add(callId);
  }

  for (const search of operations.filter((operation) => operation.kind === 'search')) {
    messages.push(toolUseRow(timestamp, 'WebSearch', JSON.stringify({ query: search.queries.join(' | ') }), nextRowId()));
  }

  for (const plan of operations.filter((operation) => operation.kind === 'plan')) {
    // The script's own result covers whatever else it did, so the plan row is
    // closed here — without one it would read as still running.
    const planCallId = nextRowId();
    messages.push(
      toolUseRow(timestamp, 'TodoWrite', JSON.stringify({ todos: plan.todos }), planCallId),
      emptyToolResult(timestamp, planCallId),
    );
  }

  const patches = operations.filter((operation) => operation.kind === 'patch');
  if (patches.length > 0) {
    const rows = patches
      .flatMap((patch) => parseCodexPatch(patch.patch))
      .map((change, index) => fileChangeToToolMessage(change, timestamp, index === 0 ? nextRowId() : `${callId}#${index}`));
    state.addPatchRows(callId, rows, timestamp);
    state.pendingPatchCallId = callId;
  }

  if (!outputOwnerAssigned) {
    // Every recognized operation produced no row (an empty patch, say).
    // Nothing owns the output, so drop it rather than leaving it loose.
    state.ignoredToolCallIds.add(callId);
  }
}

function readApplyPatchCall(state: CodexHistoryState, call: CodexToolCall): void {
  const rows = parseCodexPatch(String(call.rawInput ?? ''))
    .map((change, index) => fileChangeToToolMessage(change, call.timestamp, `${call.callId}#${index}`));
  state.addPatchRows(call.callId, rows, call.timestamp);
  state.pendingPatchCallId = call.callId;
  // The call's own output is a bare `{}`; the per-file rows carry the result.
  ignoreToolCall(state, call);
}

function readShellCall(state: CodexHistoryState, { callId, rawInput, timestamp }: CodexToolCall): void {
  state.messages.push(toolUseRow(timestamp, 'Bash', JSON.stringify({ command: readCodexShellCommand(rawInput) }), callId));
  state.shellCallIds.add(callId);
}

/** Routes a call's output to the row that owns it. */
function readToolOutput(state: CodexHistoryState, payload: AnyRecord, timestamp: string): void {
  const callId = readNonEmptyString(payload.call_id) ?? '';
  const rawOutput = extractCodexToolOutput(payload.output);

  const continuedCallId = state.waitCallToExecCall.get(callId);
  if (continuedCallId) {
    continueExecOutput(state, continuedCallId, rawOutput, timestamp);
    return;
  }

  const subagent = state.subagentsByCallId.get(callId);
  if (subagent) {
    // The sub_agent_activity event normally supplies the path.
    state.linkSubagentPath(subagent, readNonEmptyString(parseCodexArguments(rawOutput)?.task_name));
    return;
  }

  if (state.ignoredToolCallIds.has(callId)) {
    return;
  }

  if (state.shellCallIds.has(callId)) {
    readShellOutput(state, callId, rawOutput, timestamp);
    return;
  }

  state.pushToolResult(callId, timestamp, rawOutput, false);
}

/** A wait / stdin poll delivers the tail of an earlier command's output. */
function continueExecOutput(state: CodexHistoryState, execCallId: string, rawOutput: string, timestamp: string): void {
  const cleaned = readCodexStdinOutput(rawOutput) ?? cleanCodexShellOutput(rawOutput);
  const accumulated = `${state.pendingExecOutput.get(execCallId) || ''}${cleaned.output}`;
  state.pendingExecOutput.set(execCallId, accumulated);
  if (cleaned.runningCellId) {
    return;
  }
  if (state.runningExecCallId === execCallId) {
    state.runningExecCallId = null;
  }
  state.pushToolResult(execCallId, timestamp, accumulated, isFailedExit(cleaned));
}

/** A command still running in the background reports its cell id; its output is finished by a later poll. */
function readShellOutput(state: CodexHistoryState, callId: string, rawOutput: string, timestamp: string): void {
  const cleaned = cleanCodexShellOutput(rawOutput);
  if (cleaned.runningCellId) {
    state.execCallByCellId.set(cleaned.runningCellId, callId);
    state.pendingExecOutput.set(callId, cleaned.output);
    state.runningExecCallId = callId;
    return;
  }
  const accumulated = `${state.pendingExecOutput.get(callId) || ''}${cleaned.output}`;
  state.pushToolResult(callId, timestamp, accumulated, isFailedExit(cleaned));
}

/**
 * Loads each spawned agent's own rollout and hangs its timeline off the
 * `Task` row that started it.
 */
async function attachCodexSubagentTranscripts(
  parentFilePath: string,
  subagentsByCallId: Map<string, CodexSubagentRecord>,
): Promise<void> {
  for (const record of subagentsByCallId.values()) {
    const agentName = record.agentPath?.split('/').filter(Boolean).pop();
    // Codex has no agent-type concept the way Claude does, so `type` is left
    // unset rather than filled with the provider's own name; the panel falls
    // back to a neutral label.
    const subagent: SubagentInfo = {
      id: record.agentThreadId ?? record.toolCallId,
      description: record.description,
      status: record.isComplete ? 'completed' : 'running',
    };
    const transcript = await readSubagentTranscriptOf(parentFilePath, record.agentThreadId);
    if (transcript) {
      attachSubagentTranscript(record, subagent, transcript);
    }
    subagent.name = subagent.name ?? agentName;
    record.message.subagent = subagent;
  }
}

/** The spawned agent's own transcript, when its thread is known and its rollout found. */
async function readSubagentTranscriptOf(
  parentFilePath: string,
  agentThreadId: string | undefined,
): Promise<CodexSubagentTranscript | null> {
  if (!agentThreadId) {
    return null;
  }
  const rolloutPath = await findCodexSubagentRollout(parentFilePath, agentThreadId);
  return rolloutPath ? readCodexSubagentTranscript(rolloutPath) : null;
}

function attachSubagentTranscript(record: CodexSubagentRecord, subagent: SubagentInfo, transcript: CodexSubagentTranscript): void {
  if (transcript.activity.length > 0) {
    record.message.subagentTools = transcript.activity
      .slice(0, MAX_TRANSMITTED_SUBAGENT_ACTIVITIES)
      .map(truncateSubagentActivity);
    subagent.activityCount = transcript.activity.length;
  }
  subagent.name = transcript.nickname;
  subagent.model = transcript.model;
}

// ─── Normalization ──────────────────────────────────────────────────────────

/** The fields every normalized Codex message starts with. */
type CodexEnvelope = { id: string; sessionId: string | null; timestamp: string; provider: typeof PROVIDER };

type CodexNormalizer = (raw: AnyRecord, envelope: CodexEnvelope) => NormalizedMessage[];

function codexEnvelope(raw: AnyRecord, sessionId: string | null): CodexEnvelope {
  return {
    id: raw.uuid || generateMessageId('codex'),
    sessionId,
    timestamp: raw.timestamp || new Date().toISOString(),
    provider: PROVIDER,
  };
}

/** Joins the text of a history message's content; `undefined` when it is neither a string nor a list of parts. */
function flattenHistoryContent(content: unknown): string | undefined {
  if (typeof content === 'string') {
    return content;
  }
  return Array.isArray(content)
    ? content
      .map((part: string | AnyRecord) => typeof part === 'string' ? part : part?.text || '')
      .filter(Boolean)
      .join('\n')
    : undefined;
}

const normalizeHistoryUserMessage: CodexNormalizer = (raw, envelope) => {
  const parsedFiles = parseFilesInputTag(flattenHistoryContent(raw.message.content) ?? String(raw.message.content || ''));
  const rawImages = Array.isArray(raw.images) && raw.images.length > 0 ? raw.images : undefined;
  const files = parsedFiles.attachments.length > 0 ? parsedFiles.attachments : undefined;
  if (!parsedFiles.text.trim() && !rawImages && !files) {
    return [];
  }
  return [createNormalizedMessage({
    ...envelope,
    kind: 'text',
    role: 'user',
    content: parsedFiles.text,
    images: rawImages,
    files,
    // The enclosing turn, when the reader could name one. The envelope id is
    // not usable for this: Codex rows carry no id, so it is synthesized per
    // read and would address a different message every time.
    transcriptAnchorId: readNonEmptyString(raw.turnId),
  })];
};

/**
 * How each compact history record becomes a normalized message. A record is
 * not tagged by one field — reasoning can be flagged rather than typed, and a
 * tool call can carry only its name — so the rules are tried in order and the
 * first that matches wins.
 */
const CODEX_HISTORY_RULES: Array<{ matches: (raw: AnyRecord) => unknown; normalize: CodexNormalizer }> = [
  {
    matches: (raw) => raw.type === 'status_note' && typeof raw.content === 'string',
    normalize: (raw, envelope) =>
      [createNormalizedMessage({ ...envelope, kind: 'task_notification', summary: raw.content, status: 'info' })],
  },
  {
    matches: (raw) => raw.type === 'thinking' || raw.isReasoning,
    normalize: (raw, envelope) => {
      const content = typeof raw.message?.content === 'string' ? raw.message.content : '';
      return content.trim() ? [createNormalizedMessage({ ...envelope, kind: 'thinking', content })] : [];
    },
  },
  {
    matches: (raw) => raw.message?.role === 'user',
    normalize: normalizeHistoryUserMessage,
  },
  {
    matches: (raw) => raw.message?.role === 'assistant',
    normalize: (raw, envelope) => {
      const content = flattenHistoryContent(raw.message.content) ?? '';
      return content.trim()
        ? [createNormalizedMessage({ ...envelope, kind: 'text', role: 'assistant', content, memoryCitations: raw.memoryCitations })]
        : [];
    },
  },
  {
    matches: (raw) => raw.type === 'tool_use' || raw.toolName,
    normalize: (raw, envelope) => [createNormalizedMessage({
      ...envelope,
      kind: 'tool_use',
      toolName: raw.toolName || 'Unknown',
      toolInput: raw.toolInput,
      toolId: raw.toolCallId || envelope.id,
      subagentTools: raw.subagentTools,
      subagent: raw.subagent,
      memoryCitations: raw.memoryCitations,
    })],
  },
  {
    matches: (raw) => raw.type === 'tool_result',
    normalize: (raw, envelope) => [createNormalizedMessage({
      ...envelope,
      kind: 'tool_result',
      toolId: raw.toolCallId || '',
      content: raw.output || '',
      isError: Boolean(raw.isError),
    })],
  },
];

/**
 * Normalizes a persisted Codex JSONL entry.
 *
 * Live Codex SDK events are transformed before they reach normalizeMessage(),
 * while history entries already use the compact message/tool shape produced
 * by getCodexSessionMessages().
 */
function normalizeCodexHistoryEntry(raw: AnyRecord, sessionId: string | null): NormalizedMessage[] {
  const envelope = codexEnvelope(raw, sessionId);
  return CODEX_HISTORY_RULES.find((rule) => rule.matches(raw))?.normalize(raw, envelope) ?? [];
}

/** A tool row keyed by the envelope id, so its paired result can find it. */
function liveToolUse(envelope: CodexEnvelope, toolName: string, toolInput: unknown, extra: AnyRecord = {}): NormalizedMessage {
  return createNormalizedMessage({ ...envelope, kind: 'tool_use', toolName, toolInput, toolId: envelope.id, ...extra });
}

/**
 * The SDK reports a tool's output on the item itself; the UI reads tool output
 * from a paired result, so one is emitted next to the tool row.
 */
function liveToolResult(envelope: CodexEnvelope, content: string, isError: boolean): NormalizedMessage {
  return createNormalizedMessage({
    ...envelope,
    id: `${envelope.id}_result`,
    kind: 'tool_result',
    toolId: envelope.id,
    content,
    isError,
  });
}

const normalizeUnknownLiveItem: CodexNormalizer = (raw, envelope) =>
  [liveToolUse(envelope, raw.itemType || 'Unknown', raw.item || raw)];

/** Live SDK items, by item type; anything else is shown as a generic tool row. */
const CODEX_LIVE_ITEM_NORMALIZERS = new Map<string, CodexNormalizer>([
  ['agent_message', (raw, envelope) => {
    const cited = readCodexMemoryCitations(String(raw.message?.content || ''));
    const proposedPlan = readCodexProposedPlan(cited.text);
    // Same unification as history: a proposed plan is a plan card, not an
    // assistant paragraph that happens to start with a tag.
    return [proposedPlan
      ? liveToolUse(envelope, 'ExitPlanMode', { plan: proposedPlan }, { memoryCitations: cited.memoryCitations })
      : createNormalizedMessage({
        ...envelope,
        kind: 'text',
        role: 'assistant',
        content: cited.text,
        memoryCitations: cited.memoryCitations,
      })];
  }],
  ['reasoning', (raw, envelope) =>
    [createNormalizedMessage({ ...envelope, kind: 'thinking', content: raw.message?.content || '' })]],
  ['command_execution', (raw, envelope) => {
    const toolUse = liveToolUse(envelope, 'Bash', { command: raw.command }, { status: raw.status });
    const partialOutput = typeof raw.output === 'string' ? raw.output : '';
    // Emitting the result while the command is still running is what lets its
    // output stream into the row instead of appearing only at the end.
    return raw.status === 'in_progress' && !partialOutput
      ? [toolUse]
      : [toolUse, liveToolResult(
        envelope,
        partialOutput,
        raw.status === 'failed' || (typeof raw.exitCode === 'number' && raw.exitCode !== 0),
      )];
  }],
  // One row per file so each change gets the same diff view as an Edit.
  ['file_change', (raw, envelope) => (Array.isArray(raw.changes) ? raw.changes : []).map(
    (change: AnyRecord, index: number) => liveToolUse(
      { ...envelope, id: `${envelope.id}_${index}` },
      change?.kind === 'add' ? 'Write' : 'Edit',
      { file_path: change?.path, old_string: '', new_string: '' },
      { status: raw.status },
    ),
  )],
  ['mcp_tool_call', (raw, envelope) => {
    const toolName = raw.server ? `mcp__${String(raw.server)}__${String(raw.tool ?? 'tool')}` : String(raw.tool || 'MCP');
    const toolUse = liveToolUse(envelope, toolName, raw.arguments, { status: raw.status });
    return raw.status === 'in_progress'
      ? [toolUse]
      : [toolUse, liveToolResult(
        envelope,
        raw.error ? String((raw.error as AnyRecord)?.message ?? raw.error) : JSON.stringify(raw.result ?? ''),
        Boolean(raw.error) || raw.status === 'failed',
      )];
  }],
  ['web_search', (raw, envelope) => [liveToolUse(envelope, 'WebSearch', { query: raw.query })]],
  // Codex's live plan uses `{text, completed}`; Claude's TodoWrite uses
  // `{content, status}`. Normalizing here means one renderer, not two.
  ['todo_list', (raw, envelope) => [liveToolUse(envelope, 'TodoWrite', {
    todos: (Array.isArray(raw.items) ? raw.items : []).map((item: AnyRecord) => ({
      content: String(item?.text ?? ''),
      status: item?.completed ? 'completed' : 'pending',
    })),
  })]],
  ['error', (raw, envelope) =>
    [createNormalizedMessage({ ...envelope, kind: 'error', content: raw.message?.content || 'Unknown error' })]],
]);

/** Transformed live SDK events, by event type. */
const CODEX_LIVE_NORMALIZERS = new Map<string, CodexNormalizer>([
  ['item', (raw, envelope) => {
    // Live items carry a stable SDK id, so an in-progress row and its later
    // completion collapse onto the same transcript entry instead of stacking.
    const itemEnvelope = { ...envelope, id: readNonEmptyString(raw.itemId) ?? envelope.id };
    return (CODEX_LIVE_ITEM_NORMALIZERS.get(raw.itemType) ?? normalizeUnknownLiveItem)(raw, itemEnvelope);
  }],
  ['turn_complete', (_raw, envelope) => [createNormalizedMessage({ ...envelope, kind: 'complete' })]],
  ['turn_failed', (raw, envelope) =>
    [createNormalizedMessage({ ...envelope, kind: 'error', content: raw.error?.message || 'Turn failed' })]],
]);

/** The provider registry uses this reader for session history and message edits. */
export class CodexSessionsProvider implements IProviderSessions {
  /**
   * Resolves the last turn to keep when the turn `anchorId` names is replaced.
   *
   * `thread/fork`'s `lastTurnId` is inclusive of the turn it names, which is
   * the same thing this contract's `resumeThroughId` means, so the answer is
   * simply the turn before the edited one. Editing the first prompt leaves
   * nothing to keep, and `null` is how that is reported.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null }> {
    const session = sessionsDb.getSessionById(sessionId);
    const jsonlPath = session?.jsonl_path;
    if (!jsonlPath || !session?.provider_session_id) {
      return { found: false, resumeThroughId: null };
    }

    const liveTurnIds = await readCodexLiveTurnIds(jsonlPath);
    const anchorIndex = liveTurnIds.indexOf(anchorId);
    if (anchorIndex < 0) {
      return { found: false, resumeThroughId: null };
    }

    return {
      found: true,
      resumeThroughId: anchorIndex === 0 ? null : liveTurnIds[anchorIndex - 1],
    };
  }

  /**
   * Branches the conversation at `keepThroughId` and moves the session onto
   * the branch.
   *
   * Codex threads are append-only — the SDK resumes one at its tip and nothing
   * shortens it — so rewinding means copying the part being kept into a new
   * thread. The pre-edit thread stays on disk in full and is recorded as
   * superseded so the session indexer does not hand it back later.
   */
  async rewindSession(sessionId: string, keepThroughId: string | null): Promise<void> {
    const session = sessionsDb.getSessionById(sessionId);
    const supersededThreadId = session?.provider_session_id;
    if (!session || !supersededThreadId) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'EDIT_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    // Nothing of the conversation survives an edit to its first prompt, and
    // there is no such thing as a fork of no turns, so the session is simply
    // detached and the next run opens a new thread.
    if (keepThroughId === null) {
      sessionsDb.markProviderSessionSuperseded({
        providerSessionId: supersededThreadId,
        provider: PROVIDER,
        sessionId,
        jsonlPath: session.jsonl_path ?? null,
      });
      sessionsDb.detachProviderSession(sessionId);
      return;
    }

    // [local] The edited conversation keeps its other workspace roots.
    const workspaceRoots = await resolveRunnableWorkspaceRoots(
      sessionsDb.getSessionWorkspaceRoots(sessionId),
      session.project_path ?? '',
    );
    const fork = await codexAppServer.forkThread({
      threadId: supersededThreadId,
      lastTurnId: keepThroughId,
      cwd: session.project_path ?? '',
      ...(workspaceRoots.length > 0 ? { workspaceRoots } : {}),
    });

    sessionsDb.markProviderSessionSuperseded({
      providerSessionId: supersededThreadId,
      provider: PROVIDER,
      sessionId,
      jsonlPath: session.jsonl_path ?? null,
    });
    sessionsDb.repointSessionToProviderSession(sessionId, {
      providerSessionId: fork.threadId,
      jsonlPath: fork.path,
    });
  }

  /**
   * Normalizes either a Codex history entry or a transformed live SDK event.
   */
  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const raw = readObjectRecord(rawMessage);
    if (!raw) {
      return [];
    }

    if (raw.message?.role) {
      return normalizeCodexHistoryEntry(raw, sessionId);
    }

    return CODEX_LIVE_NORMALIZERS.get(raw.type)?.(raw, codexEnvelope(raw, sessionId)) ?? [];
  }

  /**
   * Loads Codex JSONL history and keeps token usage metadata when the
   * transcript reported it.
   */
  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;

    let result: CodexHistoryResult;
    try {
      result = await getCodexSessionMessages(sessionId);
    } catch (error) {
      // A broken inherited snapshot must not masquerade as an empty thread.
      if (error instanceof AppError && error.code.startsWith('CODEX_HISTORY_SOURCE_')) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[CodexProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }

    const normalized = result.messages.flatMap((raw) => normalizeCodexHistoryEntry(raw, sessionId));

    // The last result written for a call is the one its row shows.
    const resultsByToolId = new Map(normalized
      .filter((msg) => msg.kind === 'tool_result' && msg.toolId)
      .map((msg) => [msg.toolId, msg]));
    for (const msg of normalized) {
      const toolResult = msg.kind === 'tool_use' && msg.toolId ? resultsByToolId.get(msg.toolId) : undefined;
      if (toolResult) {
        msg.toolResult = { content: toolResult.content, isError: toolResult.isError };
      }
    }

    // Everything the transcript draws, and nothing else — so a page of N rows
    // is N rows the user sees, and `total` counts the same thing.
    const transcript = prepareTranscriptMessages(normalized);
    const total = transcript.length;
    const normalizedOffset = Math.max(0, offset);
    const normalizedLimit = limit === null ? null : Math.max(0, limit);
    const { page, hasMore } = sliceTailPage(transcript, normalizedLimit, normalizedOffset);

    return {
      messages: page,
      total,
      hasMore,
      offset: normalizedOffset,
      limit: normalizedLimit,
      tokenUsage: result.tokenUsage,
    };
  }
}
