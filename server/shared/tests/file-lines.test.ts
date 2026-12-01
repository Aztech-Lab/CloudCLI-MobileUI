import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';

import { readFileLineBytes, readFileLines } from '@/shared/file-lines.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-lines-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function write(name: string, content: string | Buffer): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

async function collect(lines: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const line of lines) {
    out.push(line);
  }
  return out;
}

const viaReadline = (file: string) =>
  collect(readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity }));

test('yields the lines readline yields', async () => {
  const cases: Record<string, string> = {
    plain: 'a\nb\nc\n',
    noTrailingNewline: 'a\nb',
    crlf: 'a\r\nb\r\n',
    emptyLines: '\n\na\n\n',
    empty: '',
    // Rows longer than a chunk, with multi-byte characters across every
    // chunk boundary and a CRLF split by one.
    longRows: `${'é'.repeat(700_000)}\n${'x'.repeat(1024 * 1024 - 1)}\r\n${'日本'.repeat(400_000)}`,
  };
  for (const [name, content] of Object.entries(cases)) {
    const file = write(`${name}.txt`, content);
    assert.deepEqual(await collect(readFileLines(file)), await viaReadline(file), name);
  }
});

test('stops at an inclusive end offset', async () => {
  const file = write('end.txt', 'first\nsecond\nthird\n');
  assert.deepEqual(await collect(readFileLines(file, { end: 'first\nsec'.length - 1 })), ['first', 'sec']);
});

test('starts at an inclusive start offset', async () => {
  const file = write('start.txt', 'first\nsecond\nthird\n');
  assert.deepEqual(await collect(readFileLines(file, { start: 'first\nsec'.length })), ['ond', 'third']);
});

test('the byte lines keep a CRLF ending\'s \\r, so every newline-ended line took its length plus one', async () => {
  const content = 'a\r\nbé\n\nlast';
  const file = write('bytes.txt', content);
  const lines: Buffer[] = [];
  for await (const bytes of readFileLineBytes(file)) {
    lines.push(bytes);
  }
  assert.deepEqual(lines.map((bytes) => bytes.toString('utf8')), ['a\r', 'bé', '', 'last']);
  assert.equal(lines.reduce((sum, bytes) => sum + bytes.length + 1, 0) - 1, Buffer.byteLength(content));
});

test('leaving early closes the file', async () => {
  // Longer than one chunk, so the stream is still open when the loop leaves.
  const file = write('early.txt', `a\n${'b'.repeat(3 * 1024 * 1024)}\n`);
  const streams: fs.ReadStream[] = [];
  const createReadStream = fs.createReadStream;
  (fs as { createReadStream: typeof fs.createReadStream }).createReadStream = ((...args: Parameters<typeof createReadStream>) => {
    const stream = createReadStream(...args);
    streams.push(stream);
    return stream;
  }) as typeof createReadStream;

  try {
    const lines = readFileLines(file);
    for await (const line of lines) {
      assert.equal(line, 'a');
      break;
    }
    assert.equal(streams.length, 1);
    assert.equal(streams[0]!.destroyed, true);
    assert.deepEqual(await lines.next(), { done: true, value: undefined });
  } finally {
    (fs as { createReadStream: typeof fs.createReadStream }).createReadStream = createReadStream;
  }
});

test('a missing file rejects on the first read', async () => {
  await assert.rejects(collect(readFileLines(path.join(dir, 'missing.txt'))), { code: 'ENOENT' });
});
