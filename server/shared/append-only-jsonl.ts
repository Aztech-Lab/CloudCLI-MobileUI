import fsp from 'node:fs/promises';

import { decodeLine, readFileLineBytes } from '@/shared/file-lines.js';
import type { AnyRecord } from '@/shared/types.js';

/**
 * [local] The parsed rows of append-only JSONL files, kept between reads so a
 * file that has only grown is parsed from where the last read stopped.
 *
 * A live Claude session's transcript gains rows all the time, and every read
 * of its history after it grew parsed the whole file again: about 0.5 s of
 * CPU and 200 MB of garbage for a 60 MB transcript, on each refresh the
 * client makes when a turn ends. Reading, decoding and parsing the lines was
 * nearly all of it, so the rows themselves are what is kept.
 *
 * A file continues its entry when it is the same file (device and inode),
 * at least as long as the part already read, and still holds the same bytes
 * at the start and just before where the last read stopped. Anything else
 * (truncated, replaced, rewritten in place) is read again from the start.
 *
 * Only lines a newline ended are kept. A last line without one may still be
 * being written: it is parsed and returned with that read, as a plain read
 * would, but read again next time. A line that is not JSON is skipped, as
 * the readers this replaces skipped it.
 *
 * Each row passes a `prepare` step once, as it is read, which decides whether
 * it is kept and what is kept of it: the Claude reader drops rows that are not
 * turns and stores a row's pictures as files (shared/transcript-images.ts), so
 * kept rows hold names, not base64.
 *
 * The rows are shared between reads and must not be mutated; each read
 * returns a new array of them.
 */

const noop = (): void => {};

/** How many bytes at the start of a file, and before the end of what was read, must match. */
const FINGERPRINT_BYTES = 256;

type Entry = {
  dev: number;
  ino: number;
  /** Bytes of the file read so far: always just after a newline. */
  offset: number;
  head: Buffer;
  tail: Buffer;
  rows: AnyRecord[];
};

type Limits = {
  /** Most files kept at once. */
  maxEntries: number;
  /**
   * Most file bytes kept at once, the newest file included: a file larger
   * than this is read whole every time, as without this cache. Kept rows
   * hold their tool results whole, so they take about as much heap as their
   * lines took on disk (less when `prepare` drops pictures).
   */
  maxTotalBytes: number;
};

async function readBytes(handle: fsp.FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/** The bytes that must still be there for a file to continue an entry that has read `offset` bytes. */
async function readFingerprint(handle: fsp.FileHandle, offset: number): Promise<{ head: Buffer; tail: Buffer }> {
  const length = Math.min(FINGERPRINT_BYTES, offset);
  const [head, tail] = await Promise.all([readBytes(handle, 0, length), readBytes(handle, offset - length, length)]);
  return { head, tail };
}

/** The object a line holds, or null for a blank line, a line that is not JSON, or JSON that is not an object. */
const parseLine = (bytes: Buffer): AnyRecord | null => {
  const line = decodeLine(bytes);
  if (!line.trim()) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as AnyRecord : null;
};

export class AppendOnlyJsonlRows {
  private readonly entries = new Map<string, Entry>();
  /** The read in progress per file: reads of one file run one after another, each from where the last stopped. */
  private readonly reading = new Map<string, Promise<AnyRecord[]>>();

  /**
   * @param prepare What is kept of a row, decided once per row as it is read: null drops it.
   */
  constructor(
    private readonly prepare: (row: AnyRecord) => AnyRecord | null,
    private readonly limits: Limits,
  ) {}

  /** Every accepted row of the file, in file order. Rejects as reading the file would (a missing file, say). */
  read(filePath: string): Promise<AnyRecord[]> {
    // A read that failed has told its own caller; the next one starts anyway.
    const previous = this.reading.get(filePath)?.then(noop, noop) ?? Promise.resolve();
    const next = previous.then(() => this.catchUp(filePath));
    this.reading.set(filePath, next);
    const settle = () => {
      if (this.reading.get(filePath) === next) {
        this.reading.delete(filePath);
      }
    };
    next.then(settle, settle);
    return next;
  }

  private async catchUp(filePath: string): Promise<AnyRecord[]> {
    const handle = await fsp.open(filePath, 'r');
    try {
      const stat = await handle.stat();
      const entry = await this.continuedEntry(filePath, handle, stat) ?? {
        dev: stat.dev, ino: stat.ino, offset: 0, head: Buffer.alloc(0), tail: Buffer.alloc(0), rows: [],
      };
      this.entries.delete(filePath);

      const unfinished = entry.offset < stat.size ? await this.readNewLines(filePath, entry, stat.size) : null;
      Object.assign(entry, await readFingerprint(handle, entry.offset));
      this.entries.set(filePath, entry);
      this.evictOverBudget();

      return unfinished ? [...entry.rows, unfinished] : [...entry.rows];
    } finally {
      await handle.close();
    }
  }

  /** The file's entry when the file is still what was read, only longer; otherwise none. */
  private async continuedEntry(filePath: string, handle: fsp.FileHandle, stat: { dev: number; ino: number; size: number }): Promise<Entry | null> {
    const entry = this.entries.get(filePath);
    if (!entry || entry.dev !== stat.dev || entry.ino !== stat.ino || stat.size < entry.offset) {
      return null;
    }
    const { head, tail } = await readFingerprint(handle, entry.offset);
    return head.equals(entry.head) && tail.equals(entry.tail) ? entry : null;
  }

  /** The kept form of a line's row, or null when the line holds no row or the row is dropped. */
  private keep(bytes: Buffer): AnyRecord | null {
    const row = parseLine(bytes);
    return row && this.prepare(row);
  }

  /**
   * Reads `[entry.offset, size)` into the entry and moves its offset past the
   * last newline. Returns the kept row on a last line without a newline, if any.
   */
  private async readNewLines(filePath: string, entry: Entry, size: number): Promise<AnyRecord | null> {
    let pending: Buffer | null = null;
    const commit = (bytes: Buffer) => {
      const row = this.keep(bytes);
      if (row) {
        entry.rows.push(row);
      }
      entry.offset += bytes.length + 1;
    };

    for await (const bytes of readFileLineBytes(filePath, { start: entry.offset, end: size - 1 })) {
      if (pending) {
        commit(pending);
      }
      pending = bytes;
    }
    if (!pending) {
      return null;
    }
    if (entry.offset + pending.length + 1 === size) {
      commit(pending);
      return null;
    }
    return this.keep(pending);
  }

  private evictOverBudget(): void {
    let totalBytes = [...this.entries.values()].reduce((sum, entry) => sum + entry.offset, 0);
    for (const [filePath, entry] of this.entries) {
      if (totalBytes <= this.limits.maxTotalBytes && this.entries.size <= this.limits.maxEntries) {
        return;
      }
      totalBytes -= entry.offset;
      this.entries.delete(filePath);
    }
  }
}
