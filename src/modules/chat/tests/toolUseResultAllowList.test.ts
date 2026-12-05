import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { TOOL_USE_RESULT_FIELDS } from '@shared/toolUseResult';

/**
 * The server sends a tool's structured result (`toolUseResult`) with only the fields
 * TOOL_USE_RESULT_FIELDS keeps (docs/fork/TOOL_RESULT_PAYLOAD.md). This scan holds the client
 * to that list in both directions:
 *
 * - a read of a field no tool keeps would find nothing in production, though a test fixture
 *   carrying the whole result would pass;
 * - a kept field nothing reads any longer is bytes on every row for no one.
 *
 * The type (ToolUseResultSummary) already stops a typed read of an unknown field; the scan
 * also stops the ways around it (a cast, an index, an `unknown` or `any` declaration, another
 * name), and it is what notices a field going unread. So a read is written as `toolUseResult?.field`, on a
 * property or variable of that name.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const sourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) {
    return entry.name === 'tests' ? [] : sourceFiles(full);
  }
  return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
});

// [local] The checklist replay (shared with the server) reads the Task tools' results for the client.
const SHARED_READERS = [path.resolve(SRC, '..', 'shared', 'checklist.ts')];

const SOURCES = [...sourceFiles(SRC), ...SHARED_READERS]
  .map((file) => ({ file: path.relative(SRC, file), text: fs.readFileSync(file, 'utf8') }))
  .filter(({ text }) => text.includes('toolUseResult'));

/** Every `pattern` match in the client's sources, as `file: match`. Patterns skip a file path (`shared/toolUseResult.ts`). */
const findAll = (pattern: RegExp) => SOURCES.flatMap(({ file, text }) =>
  [...text.matchAll(pattern)].map((match) => ({ file, match })));

const KEPT_FIELDS = new Set(Object.values(TOOL_USE_RESULT_FIELDS).flat());

describe('the client reads of toolUseResult', () => {
  it('finds the readers it is meant to guard', () => {
    expect(SOURCES.map(({ file }) => file)).toEqual(expect.arrayContaining([
      'modules/chat/tools/BashEditDiff.tsx',
      'modules/chat/utils/backgroundTasks.ts',
    ]));
  });

  it('reads only fields the server keeps, and every field it keeps', () => {
    const read = new Set(findAll(/(?<![/\w])toolUseResult\??\.([A-Za-z_$][\w$]*)/g).map(({ match }) => match[1]));
    expect([...read].filter((field) => !KEPT_FIELDS.has(field as never)).sort()).toEqual([]);
    expect([...KEPT_FIELDS].filter((field) => !read.has(field)).sort()).toEqual([]);
  });

  it('never reads past its type', () => {
    const bypasses = [
      ...findAll(/(?<![/\w])toolUseResult\)?\s+as\s/g),
      ...findAll(/(?<![/\w])toolUseResult\??\.?\[/g),
      ...findAll(/(?<![/\w])toolUseResult\??\s*:\s*(?:unknown|any)\b/g),
      ...findAll(/\}\s*=\s*[\w$.?]*toolUseResult\b/g),
      // Under another name its reads go unseen, and untyped when it came off an `any`.
      ...findAll(/\b(?:const|let|var)\s+(?!toolUseResult\b)[\w$]+[^=\n]*=\s*[\w$.?]*toolUseResult\b(?!\??\.)/g),
    ].map(({ file, match }) => `${file}: ${match[0]}`);
    expect(bypasses).toEqual([]);
  });
});
