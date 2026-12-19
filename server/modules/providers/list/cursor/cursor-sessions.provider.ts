import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { parseFilesInputTag, parseImagesInputTag } from '@/shared/image-attachments.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import { projectToolUseResult } from '@/shared/message-unification.js';
import type { AnyRecord, FetchHistoryOptions, FetchHistoryResult, NormalizedMessage } from '@/shared/types.js';
import {
  createNormalizedMessage,
  generateMessageId,
  readObjectRecord,
  sanitizeLeafDirectoryName,
  sliceTailPage,
} from '@/shared/utils.js';
import {
  orderCursorMessageBlobs,
  type CursorDbBlob,
  type CursorMessageBlob,
} from '@/modules/providers/list/cursor/cursor-store-blobs.js';

export type { CursorMessageBlob };

const PROVIDER = 'cursor';

function isInternalCursorText(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }

  const normalized = value.trim();
  return normalized.startsWith('<user_info>') || normalized.startsWith('<system_reminder>');
}

function isInternalCursorPart(part: unknown): boolean {
  if (!part || typeof part !== 'object') {
    return false;
  }

  const record = part as AnyRecord;
  const type = typeof record.type === 'string' ? record.type : '';
  if (type === 'user_info' || type === 'system_reminder') {
    return true;
  }

  return isInternalCursorText(record.text);
}

function unwrapUserQueryText(value: string, role: 'user' | 'assistant'): string {
  if (role !== 'user') {
    return value;
  }

  // Cursor wraps user turns as `<timestamp>…</timestamp>\n<user_query>…</user_query>`.
  // Show only the `<user_query>` content, trimmed so there are no blank lines
  // at the top/bottom and the `<timestamp>` prefix is dropped entirely.
  const openTag = '<user_query>';
  const closeTag = '</user_query>';
  const openIndex = value.indexOf(openTag);
  if (openIndex >= 0) {
    const afterOpen = value.slice(openIndex + openTag.length);
    const closeIndex = afterOpen.lastIndexOf(closeTag);
    const inner = closeIndex >= 0 ? afterOpen.slice(0, closeIndex) : afterOpen;
    return inner.trim();
  }

  // No `<user_query>` wrapper: still strip a leading `<timestamp>…</timestamp>`.
  return value.replace(/^\s*<timestamp>[\s\S]*?<\/timestamp>\s*/, '').trim();
}

/**
 * Unwraps one user-authored text payload and splits off the `<images_input>`
 * attachment block appended by the chat composer. Assistant text passes
 * through untouched.
 */
function extractUserTextAndImages(value: string, role: CursorRole): CursorTextParts {
  return splitUserAttachments(unwrapUserQueryText(value, role), role);
}

type CursorRole = 'user' | 'assistant';

type CursorTextParts = {
  text: string;
  images?: Array<{ path: string; name?: string }>;
  files?: Array<{ path: string; name?: string }>;
};

/** Splits the composer's `<images_input>` and `<files_input>` blocks off user text. */
function splitUserAttachments(text: string, role: CursorRole): CursorTextParts {
  if (role !== 'user') {
    return { text };
  }

  const parsedImages = parseImagesInputTag(text);
  const parsedFiles = parseFilesInputTag(parsedImages.text);
  return {
    text: parsedFiles.text,
    images: parsedImages.attachments.length > 0 ? parsedImages.attachments : undefined,
    files: parsedFiles.attachments.length > 0 ? parsedFiles.attachments : undefined,
  };
}

function normalizeToolId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();
  return normalized ? normalized : null;
}

function extractCursorToolResultContent(item: AnyRecord): string {
  if (typeof item.result === 'string' && item.result.trim()) {
    return item.result;
  }

  if (typeof item.output === 'string' && item.output.trim()) {
    return item.output;
  }

  if (Array.isArray(item.experimental_content)) {
    const experimentalText = item.experimental_content
      .map((part: unknown) => {
        if (typeof part === 'string') {
          return part;
        }
        if (part && typeof part === 'object') {
          const record = part as AnyRecord;
          if (typeof record.text === 'string') {
            return record.text;
          }
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');

    if (experimentalText.trim()) {
      return experimentalText;
    }
  }

  return typeof item.result === 'string' ? item.result : '';
}

function parseCursorToolInput(rawInput: unknown): unknown {
  if (typeof rawInput !== 'string') {
    return rawInput;
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return rawInput;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return rawInput;
  }
}

function normalizeCursorToolInput(toolName: string, rawInput: unknown): unknown {
  const parsed = parseCursorToolInput(rawInput);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return parsed;
  }

  const input = parsed as AnyRecord;
  const normalized: AnyRecord = { ...input };

  const filePath = input.file_path
    ?? input.filePath
    ?? input.path
    ?? input.file
    ?? input.filename;
  if (typeof filePath === 'string' && filePath.trim()) {
    normalized.file_path = filePath;
  }

  if (toolName === 'Write') {
    const content = input.content
      ?? input.text
      ?? input.value
      ?? input.contents
      ?? input.fileContent
      ?? input.new_string
      ?? input.newString;
    if (typeof content === 'string') {
      normalized.content = content;
    }
  }

  if (toolName === 'Edit') {
    const oldString = input.old_string
      ?? input.oldString
      ?? input.old
      ?? '';
    const newString = input.new_string
      ?? input.newString
      ?? input.new
      ?? input.content
      ?? '';

    if (typeof oldString === 'string') {
      normalized.old_string = oldString;
    }
    if (typeof newString === 'string') {
      normalized.new_string = newString;
    }
  }

  if (toolName === 'ApplyPatch') {
    const patch = input.patch ?? input.diff ?? input.content;
    if (typeof patch === 'string' && !normalized.patch) {
      normalized.patch = patch;
    }
  }

  return normalized;
}

/** One blob being normalized, with what every message made from it shares. */
type CursorBlobRow = {
  blob: CursorMessageBlob;
  content: AnyRecord;
  index: number;
  ts: string;
  baseId: string;
  sessionId: string | null;
};

const hasCursorText = (parts: CursorTextParts): boolean => Boolean(parts.text || parts.images || parts.files);

const cursorTextMessage = (row: CursorBlobRow, id: string, role: CursorRole, parts: CursorTextParts) =>
  createNormalizedMessage({
    id,
    sessionId: row.sessionId,
    timestamp: row.ts,
    provider: PROVIDER,
    kind: 'text',
    role,
    content: parts.text,
    images: parts.images,
    files: parts.files,
    sequence: row.blob.sequence,
    rowid: row.blob.rowid,
  });

function legacyCursorPartText(part: string | AnyRecord, role: CursorRole): string {
  if (typeof part === 'string') {
    return isInternalCursorText(part) ? '' : unwrapUserQueryText(part, role);
  }
  return isInternalCursorPart(part) ? '' : unwrapUserQueryText(part?.text || '', role);
}

function legacyCursorText(content: unknown, role: CursorRole): string {
  if (Array.isArray(content)) {
    return content.map((part: string | AnyRecord) => legacyCursorPartText(part, role)).filter(Boolean).join('\n');
  }
  return typeof content === 'string' && !isInternalCursorText(content) ? unwrapUserQueryText(content, role) : '';
}

/** A blob that keeps its turn under `message` rather than at the top level. */
function legacyCursorMessages(row: CursorBlobRow): NormalizedMessage[] {
  const message = row.content?.message;
  if (!message?.role || !message?.content || message.role === 'system') {
    return [];
  }
  const role: CursorRole = message.role === 'user' ? 'user' : 'assistant';
  const parts = splitUserAttachments(legacyCursorText(message.content, role), role);
  return parts.text?.trim() || parts.images || parts.files ? [cursorTextMessage(row, row.baseId, role, parts)] : [];
}

function cursorToolResultMessages(row: CursorBlobRow): NormalizedMessage[] {
  const { content } = row;
  const toolItems: AnyRecord[] = Array.isArray(content.content) ? content.content : [];
  const highLevelToolCallResult = (content.providerOptions?.cursor as AnyRecord | undefined)?.highLevelToolCallResult;
  return toolItems
    .filter((item) => item?.type === 'tool-result')
    .map((item) => createNormalizedMessage({
      id: `${row.baseId}_tr`,
      sessionId: row.sessionId,
      timestamp: row.ts,
      provider: PROVIDER,
      kind: 'tool_result',
      toolId: normalizeToolId(item.toolCallId)
        || normalizeToolId(item.tool_call_id)
        || normalizeToolId(highLevelToolCallResult?.toolCallId)
        || normalizeToolId(highLevelToolCallResult?.tool_call_id)
        || normalizeToolId(content.id)
        || '',
      content: extractCursorToolResultContent(item),
      isError: Boolean(item.isError || item.is_error),
      toolUseResult: highLevelToolCallResult,
    }));
}

type CursorPartReader = (
  row: CursorBlobRow,
  part: AnyRecord,
  partIdx: number,
  role: CursorRole,
) => NormalizedMessage | undefined;

const cursorToolUseMessage: CursorPartReader = (row, part, partIdx) => {
  const rawToolName = part.toolName || part.name || 'Unknown Tool';
  return createNormalizedMessage({
    id: `${row.baseId}_${partIdx}`,
    sessionId: row.sessionId,
    timestamp: row.ts,
    provider: PROVIDER,
    kind: 'tool_use',
    toolName: rawToolName === 'ApplyPatch' ? 'Edit' : rawToolName,
    toolInput: normalizeCursorToolInput(rawToolName, part.args ?? part.input),
    toolId: normalizeToolId(part.toolCallId)
      || normalizeToolId(part.tool_call_id)
      || normalizeToolId(part.id)
      || `tool_${row.index}_${partIdx}`,
  });
};

/** The message one content part of a user or assistant blob makes, keyed by part type. */
const CURSOR_PART_READERS = new Map<unknown, CursorPartReader>([
  ['text', (row, part, partIdx, role) => {
    const parts = part.text ? extractUserTextAndImages(part.text, role) : undefined;
    return parts && hasCursorText(parts) ? cursorTextMessage(row, `${row.baseId}_${partIdx}`, role, parts) : undefined;
  }],
  ['reasoning', (row, part, partIdx) => (part.text
    ? createNormalizedMessage({
      id: `${row.baseId}_${partIdx}`,
      sessionId: row.sessionId,
      timestamp: row.ts,
      provider: PROVIDER,
      kind: 'thinking',
      content: part.text,
    })
    : undefined)],
  ['tool-call', cursorToolUseMessage],
  ['tool_use', cursorToolUseMessage],
]);

/** Yields part by part, so a part that throws keeps the messages made before it. */
function* cursorPartMessages(row: CursorBlobRow, role: CursorRole): Generator<NormalizedMessage> {
  for (const [partIdx, part] of (row.content.content as AnyRecord[]).entries()) {
    const message = isInternalCursorPart(part)
      ? undefined
      : CURSOR_PART_READERS.get(part?.type)?.(row, part, partIdx, role);
    if (message) {
      yield message;
    }
  }
}

function cursorStringTurnMessages(row: CursorBlobRow, role: CursorRole): NormalizedMessage[] {
  const text = row.content.content;
  if (typeof text !== 'string' || !text.trim() || isInternalCursorText(text)) {
    return [];
  }
  const parts = extractUserTextAndImages(text, role);
  return hasCursorText(parts) ? [cursorTextMessage(row, row.baseId, role, parts)] : [];
}

function cursorTurnMessages(row: CursorBlobRow): Iterable<NormalizedMessage> {
  const role: CursorRole = row.content.role === 'user' ? 'user' : 'assistant';
  return Array.isArray(row.content.content)
    ? cursorPartMessages(row, role)
    : cursorStringTurnMessages(row, role);
}

/** Blob roles with their own reader; any other role is a user or assistant turn. */
const CURSOR_ROLE_READERS = new Map<unknown, (row: CursorBlobRow) => Iterable<NormalizedMessage>>([
  ['system', () => []],
  ['tool', cursorToolResultMessages],
]);

function cursorBlobMessages(row: CursorBlobRow): Iterable<NormalizedMessage> {
  if (!row.content?.role || !row.content?.content) {
    return legacyCursorMessages(row);
  }
  return (CURSOR_ROLE_READERS.get(row.content.role) ?? cursorTurnMessages)(row);
}

function attachCursorToolResults(messages: NormalizedMessage[]): void {
  const toolUses = new Map(messages.filter((msg) => msg.kind === 'tool_use').map((msg) => [msg.toolId, msg]));
  for (const msg of messages) {
    const toolUse = msg.kind === 'tool_result' && msg.toolId ? toolUses.get(msg.toolId) : undefined;
    if (toolUse) {
      toolUse.toolResult = {
        content: msg.content,
        isError: msg.isError,
        // This reader has no transcript pass, so the structured result is
        // cut down to what the client reads here, where its tool is known.
        toolUseResult: projectToolUseResult(toolUse.toolName, msg.toolUseResult),
      };
    }
  }
}

function compareCursorMessages(a: NormalizedMessage, b: NormalizedMessage): number {
  if (a.sequence !== undefined && b.sequence !== undefined) {
    return a.sequence - b.sequence;
  }
  if (a.rowid !== undefined && b.rowid !== undefined) {
    return a.rowid - b.rowid;
  }
  return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
}

export class CursorSessionsProvider implements IProviderSessions {
  /**
   * Loads Cursor's SQLite blob DAG and returns message blobs in conversation
   * order. Cursor history is stored as content-addressed blobs rather than JSONL.
   */
  private async loadCursorBlobs(sessionId: string, projectPath: string): Promise<CursorMessageBlob[]> {
    // Lazy-import better-sqlite3 so the module doesn't fail if it's unavailable
    const { default: Database } = await import('better-sqlite3');

    const cwdId = crypto.createHash('md5').update(projectPath || process.cwd()).digest('hex');
    const safeSessionId = sanitizeLeafDirectoryName(sessionId, 'cursor session id');
    const baseChatsPath = path.join(os.homedir(), '.cursor', 'chats', cwdId);
    const storeDbPath = path.join(baseChatsPath, safeSessionId, 'store.db');
    const resolvedBaseChatsPath = path.resolve(baseChatsPath);
    const resolvedStoreDbPath = path.resolve(storeDbPath);
    const relativeStorePath = path.relative(resolvedBaseChatsPath, resolvedStoreDbPath);
    if (relativeStorePath.startsWith('..') || path.isAbsolute(relativeStorePath)) {
      throw new Error(`Invalid cursor session path for "${sessionId}".`);
    }

    const db = new Database(resolvedStoreDbPath, { readonly: true, fileMustExist: true });

    try {
      return orderCursorMessageBlobs(db.prepare<[], CursorDbBlob>('SELECT rowid, id, data FROM blobs').all());
    } finally {
      db.close();
    }
  }

  /**
   * Normalizes live Cursor CLI NDJSON events. Persisted Cursor history is
   * normalized from SQLite blobs in fetchHistory().
   */
  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const raw = readObjectRecord(rawMessage);
    if (raw?.type === 'assistant' && raw.message?.content?.[0]?.text) {
      return [createNormalizedMessage({
        kind: 'stream_delta',
        content: raw.message.content[0].text,
        sessionId,
        provider: PROVIDER,
      })];
    }

    if (typeof rawMessage === 'string' && rawMessage.trim()) {
      return [createNormalizedMessage({
        kind: 'stream_delta',
        content: rawMessage,
        sessionId,
        provider: PROVIDER,
      })];
    }

    return [];
  }

  /**
   * Fetches and paginates Cursor session history from its project-scoped store.db.
   *
   * Pagination follows the shared tail contract (`sliceTailPage`): offset 0 is
   * the most recent page, matching every other provider.
   */
  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { projectPath = '', limit = null, offset = 0 } = options;
    // The store.db folder on disk is named after the provider-native id, not
    // the app-facing session id this method is addressed with.
    const providerSessionId = options.providerSessionId ?? sessionId;

    try {
      const blobs = await this.loadCursorBlobs(providerSessionId, projectPath);
      const allNormalized = this.normalizeCursorBlobs(blobs, sessionId);
      const renderableMessages = allNormalized.filter((msg) => msg.kind !== 'tool_result');
      const total = renderableMessages.length;
      const { page, hasMore } = sliceTailPage(renderableMessages, limit, offset);

      return {
        messages: page,
        total,
        hasMore,
        offset,
        limit,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[CursorProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }
  }

  /**
   * Converts Cursor SQLite message blobs into normalized messages and attaches
   * matching tool results to their tool_use entries.
   *
   * Public so tests can drive history normalization with synthetic blobs
   * without needing a real Cursor store.db.
   */
  normalizeCursorBlobs(blobs: CursorMessageBlob[], sessionId: string | null): NormalizedMessage[] {
    const messages: NormalizedMessage[] = [];
    const baseTime = Date.now();

    for (const [index, blob] of blobs.entries()) {
      const row: CursorBlobRow = {
        blob,
        content: blob.content,
        index,
        ts: new Date(baseTime + (blob.sequence ?? index) * 100).toISOString(),
        baseId: blob.id || generateMessageId('cursor'),
        sessionId,
      };
      try {
        for (const message of cursorBlobMessages(row)) {
          messages.push(message);
        }
      } catch (error) {
        console.warn('Error normalizing cursor blob:', error);
      }
    }

    attachCursorToolResults(messages);
    return messages.sort(compareCursorMessages);
  }
}
