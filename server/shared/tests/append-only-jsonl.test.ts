import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AppendOnlyJsonlRows } from '@/shared/append-only-jsonl.js';
import type { AnyRecord } from '@/shared/types.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'append-only-jsonl-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

let fileCount = 0;
const newFile = (content = ''): string => {
  fileCount += 1;
  const file = path.join(dir, `t${fileCount}.jsonl`);
  fs.writeFileSync(file, content);
  return file;
};
const line = (row: AnyRecord): string => `${JSON.stringify(row)}\n`;
const lines = (...ids: number[]): string => ids.map((id) => line({ id })).join('');
const ids = (rows: AnyRecord[]): unknown[] => rows.map((row) => row.id);
const asIs = (row: AnyRecord) => row;
const keepAll = () => new AppendOnlyJsonlRows(asIs, { maxEntries: 8, maxTotalBytes: 1 << 30 });

/** What reading the whole file afresh gives: the reference every cached read must equal. */
const freshRead = (file: string) => keepAll().read(file);

test('a file that grew is read on from where the last read stopped', async () => {
  const file = newFile(lines(1, 2));
  const rows = keepAll();
  const first = await rows.read(file);
  assert.deepEqual(ids(first), [1, 2]);

  fs.appendFileSync(file, lines(3));
  const second = await rows.read(file);
  assert.deepEqual(ids(second), [1, 2, 3]);
  assert.equal(second[0], first[0], 'the rows already read are kept, not parsed again');
  assert.notEqual(second, first, 'each read returns its own array');
});

test('a last line without a newline is returned but read again once it is finished', async () => {
  const file = newFile(`${lines(1)}{"id":2}`);
  const rows = keepAll();
  assert.deepEqual(ids(await rows.read(file)), [1, 2], 'a complete row without its newline yet still counts');

  fs.writeFileSync(file, `${lines(1)}{"id":2,"more":true}\n`);
  const after = await rows.read(file);
  assert.deepEqual(after.map((row) => row.more ?? null), [null, true]);
});

test('a half-written last line is skipped until it is finished', async () => {
  const file = newFile(`${lines(1)}{"id":2,"te`);
  const rows = keepAll();
  assert.deepEqual(ids(await rows.read(file)), [1]);
  fs.appendFileSync(file, 'xt":"done"}\n');
  assert.deepEqual(await rows.read(file), await freshRead(file));
});

test('a file that is not the one read before is read from the start', async () => {
  // Longer than both fingerprints together, so a change at either end is caught by its own.
  const padded = (...rowIds: number[]) => rowIds.map((id) => line({ id, pad: 'x'.repeat(100) })).join('');
  const cases: Record<string, (file: string) => void> = {
    truncated: (file) => fs.writeFileSync(file, padded(9)),
    'rewritten in place, same length, last row changed': (file) => fs.writeFileSync(file, padded(1, 2, 3, 4, 5, 6, 7, 9)),
    'rewritten in place, longer, first row changed': (file) => fs.writeFileSync(file, padded(9, 2, 3, 4, 5, 6, 7, 8, 10)),
    replaced: (file) => {
      fs.writeFileSync(`${file}.new`, padded(5, 6, 7));
      fs.renameSync(`${file}.new`, file);
    },
  };
  for (const [name, change] of Object.entries(cases)) {
    const file = newFile(padded(1, 2, 3, 4, 5, 6, 7, 8));
    const rows = keepAll();
    await rows.read(file);
    change(file);
    assert.deepEqual(await rows.read(file), await freshRead(file), name);
  }
});

test('blank lines, CRLF endings, lines that are not JSON and JSON that is not an object are handled like a plain read', async () => {
  const file = newFile(`\n${line({ id: 1 }).replace('\n', '\r\n')}not json\n42\nnull\n[1]\n${lines(2)}`);
  const rows = keepAll();
  assert.deepEqual(ids(await rows.read(file)), [1, 2]);
  fs.appendFileSync(file, `\r\n${lines(3)}`);
  assert.deepEqual(ids(await rows.read(file)), [1, 2, 3]);
});

test('what is kept of each row is decided once, as it is read: dropped or reshaped', async () => {
  const file = newFile(line({ id: 1, keep: true, bulk: 'x' }) + line({ id: 2, keep: false }));
  let prepared = 0;
  const rows = new AppendOnlyJsonlRows((row) => {
    prepared += 1;
    return row.keep === true ? { id: row.id } : null;
  }, { maxEntries: 8, maxTotalBytes: 1 << 30 });
  assert.deepEqual(await rows.read(file), [{ id: 1 }]);
  fs.appendFileSync(file, `${line({ id: 3, keep: true })}{"id":4,"keep":false}`);
  assert.deepEqual(ids(await rows.read(file)), [1, 3], 'an unfinished last row is prepared too');
  assert.equal(prepared, 4, 'rows already kept are not prepared again');
});

test('reads of one file that overlap each read on from the last, never twice', async () => {
  const file = newFile(lines(1));
  const rows = keepAll();
  const reads = [rows.read(file), rows.read(file), rows.read(file)];
  fs.appendFileSync(file, lines(2));
  for (const read of reads) {
    assert.deepEqual(ids(await read), [1, 2]);
  }
});

test('a missing file rejects, and does not stop the next read', async () => {
  const file = path.join(dir, 'missing.jsonl');
  const rows = keepAll();
  await assert.rejects(rows.read(file), { code: 'ENOENT' });
  fs.writeFileSync(file, lines(1));
  assert.deepEqual(ids(await rows.read(file)), [1]);
});

test('the least recently read files are let go past the entry or byte budget', async () => {
  const [a, b, c] = [newFile(lines(1)), newFile(lines(2)), newFile(lines(3))];
  const byEntries = new AppendOnlyJsonlRows(asIs, { maxEntries: 2, maxTotalBytes: 1 << 30 });
  const firstA = await byEntries.read(a);
  const firstC = await (async () => { await byEntries.read(b); return byEntries.read(c); })();
  assert.notEqual((await byEntries.read(a))[0], firstA[0], 'a was let go, so it is parsed again');
  assert.equal((await byEntries.read(c))[0], firstC[0], 'c was kept');

  const byBytes = new AppendOnlyJsonlRows(asIs, { maxEntries: 8, maxTotalBytes: Buffer.byteLength(lines(1)) });
  const big = newFile(lines(10, 11));
  const firstBig = await byBytes.read(big);
  assert.deepEqual(ids(firstBig), [10, 11]);
  assert.notEqual((await byBytes.read(big))[0], firstBig[0], 'a file larger than the whole budget is not kept');
});
