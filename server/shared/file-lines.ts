import fs from 'node:fs';

/**
 * The lines of a text file, streamed: what `readline` over a read stream
 * gives, without its cost.
 *
 * readline decodes every chunk to a string, splits it with a regular
 * expression and glues a line that spans chunks back together by string
 * concatenation. A Claude transcript is tens to hundreds of megabytes of
 * rows that are often longer than a chunk, so that was most of the cost of
 * reading one: 255 ms of the 346 ms a 57 MB transcript took to read and
 * parse. Here the newline is found in the raw bytes, which is safe in UTF-8
 * (0x0A never occurs inside a multi-byte character), and each line is
 * decoded once.
 *
 * A line ends at `\n`, and a `\r` before it is dropped, as readline does
 * with `crlfDelay: Infinity`. A last line without a newline is still
 * yielded; a newline at the very end yields no empty line after it. Unlike
 * readline, a lone `\r` does not end a line; no JSONL writer emits one.
 *
 * `end` is the inclusive byte offset to stop at, as `fs.createReadStream`
 * takes it. Leaving the loop early closes the file.
 */
export async function* readFileLines(
  filePath: string,
  { end }: { end?: number } = {},
): AsyncGenerator<string> {
  const stream = fs.createReadStream(filePath, { highWaterMark: CHUNK_BYTES, end });
  let carried: Buffer[] = [];

  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let start = 0;
    for (let newline = chunk.indexOf(NEWLINE); newline !== -1; newline = chunk.indexOf(NEWLINE, start)) {
      const piece = chunk.subarray(start, newline);
      yield decodeLine(carried.length > 0 ? Buffer.concat([...carried, piece]) : piece);
      carried = [];
      start = newline + 1;
    }
    if (start < chunk.length) {
      carried.push(chunk.subarray(start));
    }
  }

  if (carried.length > 0) {
    yield decodeLine(Buffer.concat(carried));
  }
}

const CHUNK_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

function decodeLine(bytes: Buffer): string {
  const withoutReturn = bytes.length > 0 && bytes[bytes.length - 1] === CARRIAGE_RETURN
    ? bytes.subarray(0, -1)
    : bytes;
  return withoutReturn.toString('utf8');
}
