import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';
import { imageThumbnails } from '@/shared/image-thumbnails.js';
import type { AnyRecord } from '@/shared/types.js';

/**
 * The pictures in a Claude transcript, kept as files so base64 stops where a
 * row is parsed (docs/fork/TOOL_IMAGES.md, pass 2).
 *
 * Claude Code records a picture as a base64 `image` block: one a tool returned
 * inside its `tool_result` (a `Read` of a screenshot, a browser capture), and
 * one you attached next to your prompt. Each is written once to the global
 * assets folder under a content-addressed name, and the row is given back with
 * the block replaced by that name and the picture's size. Nothing after the
 * parse (the row cache, the history cache, the payload, the client) holds the
 * picture's bytes; the client draws it through the assets routes.
 */

/** One stored picture: its file name in the assets folder, and its size when the header gave it. */
export type StoredImage = { path: string; width?: number; height?: number };

/** A tool result's text, as before, and the pictures taken out of it. */
export type ToolResultParts = { content: string; images: StoredImage[] };

/** File extension for each media type the Messages API accepts in an image block; nothing else is stored. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

type Size = { width: number; height: number };

/** A JPEG start-of-frame marker: C0–CF except DHT (C4), JPG (C8) and DAC (CC). */
const isStartOfFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

function jpegSize(bytes: Buffer): Size | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (isStartOfFrame(marker)) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

function webpSize(bytes: Buffer): Size | null {
  if (bytes.length < 30 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') return null;
  const SIZE_BY_CHUNK: Record<string, () => Size> = {
    'VP8 ': () => ({ width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }),
    VP8L: () => ({
      width: 1 + (bytes[21] | ((bytes[22] & 0x3f) << 8)),
      height: 1 + ((bytes[22] >> 6) | (bytes[23] << 2) | ((bytes[24] & 0x0f) << 10)),
    }),
    VP8X: () => ({ width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }),
  };
  return SIZE_BY_CHUNK[bytes.toString('latin1', 12, 16)]?.() ?? null;
}

/** Reads a picture's size from its first bytes, per media type. */
const SIZE_READERS: Readonly<Record<string, (bytes: Buffer) => Size | null>> = {
  'image/png': (bytes) => bytes.length >= 24 && bytes.toString('latin1', 12, 16) === 'IHDR'
    ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    : null,
  'image/gif': (bytes) => bytes.length >= 10 && bytes.toString('latin1', 0, 3) === 'GIF'
    ? { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
    : null,
  'image/webp': webpSize,
  'image/jpeg': jpegSize,
};

/** The picture's width and height from its header, or null. Exported for its tests. */
export function imageSize(mediaType: string, bytes: Buffer): Size | null {
  return SIZE_READERS[mediaType]?.(bytes) ?? null;
}

/**
 * How much of the base64 is decoded to find the size: a PNG, GIF or WebP
 * says it in its first 30 bytes; a JPEG after its metadata segments, which in
 * a screenshot fit well inside this. A multiple of 4, so it decodes cleanly.
 */
const SIZE_PREFIX_CHARS = 64 * 1024;

type Base64Image = { mediaType: string; data: string };

/** The block's picture when it is a well-formed base64 image block, else null. Transcript rows are external input. */
function readBase64Image(block: unknown): Base64Image | null {
  const { type, source } = (block ?? {}) as { type?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown } };
  if (type !== 'image' || source?.type !== 'base64') return null;
  const { media_type: mediaType, data } = source;
  return typeof mediaType === 'string' && typeof data === 'string' && data ? { mediaType, data } : null;
}

/** The block's picture when it is an image block this store already replaced. */
function readStoredImage(block: unknown): StoredImage | null {
  const { type, source } = (block ?? {}) as { type?: unknown; source?: AnyRecord };
  if (type !== 'image' || source?.type !== 'stored' || typeof source.path !== 'string') return null;
  const { width, height } = source;
  return { path: source.path, ...(typeof width === 'number' && typeof height === 'number' ? { width, height } : {}) };
}

const isImageBlock = (block: unknown): boolean => (block as AnyRecord | null)?.type === 'image';

const isRecord = (value: unknown): value is AnyRecord => typeof value === 'object' && value !== null && !Array.isArray(value);

export class TranscriptImageStore {
  /** Pictures already stored, by name: a picture seen again costs its hash, no `stat` and no decode. */
  private readonly known = new Map<string, StoredImage>();

  /**
   * @param dir The assets folder.
   * @param written Told of each picture written for the first time (its thumbnail gets made).
   */
  constructor(private readonly dir: string, private readonly written: (name: string, file: string) => void = () => {}) {}

  /** The stored picture for a base64 image, or null when its media type is not one we keep. */
  private store({ mediaType, data }: Base64Image): StoredImage | null {
    const extension = EXTENSIONS[mediaType];
    if (!extension) return null;

    // The name only dedupes; SHA-1 hashes twice as fast as SHA-256 here, and the base64 is hashed as is.
    const name = `img-${createHash('sha1').update(data, 'latin1').digest('hex')}.${extension}`;
    const known = this.known.get(name);
    if (known) return known;

    const file = path.join(this.dir, name);
    if (!existsSync(file)) {
      mkdirSync(this.dir, { recursive: true });
      // Written aside and renamed, so the route never serves half a file.
      const incoming = `${file}.${process.pid}.incoming`;
      writeFileSync(incoming, Buffer.from(data, 'base64'));
      renameSync(incoming, file);
      this.written(name, file);
    }
    const size = imageSize(mediaType, Buffer.from(data.slice(0, SIZE_PREFIX_CHARS), 'base64'));
    const stored = { path: name, ...size };
    this.known.set(name, stored);
    return stored;
  }

  /** The block as a stored image block when it is a base64 picture we keep; otherwise the block itself. */
  private replaceBlock(block: unknown): unknown {
    const image = readBase64Image(block);
    if (image) {
      const stored = this.store(image);
      return stored ? { type: 'image', source: { type: 'stored', ...stored } } : block;
    }
    if (isRecord(block) && block.type === 'tool_result' && Array.isArray(block.content)) {
      const content = this.replaceBlocks(block.content);
      return content === block.content ? block : { ...block, content };
    }
    return block;
  }

  /** The blocks with their pictures replaced; the same array when there were none. */
  private replaceBlocks(blocks: unknown[]): unknown[] {
    const next = blocks.map((block) => this.replaceBlock(block));
    return next.some((block, at) => block !== blocks[at]) ? next : blocks;
  }

  /**
   * A tool's structured result without its pictures' bytes: an MCP tool's
   * result is its content blocks, a `Read` of a picture keeps the base64 in
   * `file.base64`. The client reads neither (shared/toolUseResult.ts).
   */
  private replaceToolUseResult(value: unknown): unknown {
    if (Array.isArray(value)) return this.replaceBlocks(value);
    if (isRecord(value) && isRecord(value.file) && typeof value.file.base64 === 'string') {
      const { base64: _bytes, ...file } = value.file;
      return { ...value, file };
    }
    return value;
  }

  /**
   * The row with every picture stored and named in place of its base64: in
   * the prompt or tool results of `message.content`, and in the structured
   * result (`toolUseResult` on disk, `tool_use_result` live). The same row
   * when it held none, so a row already prepared passes straight through.
   */
  withStoredImages(row: AnyRecord): AnyRecord {
    const content = row.message?.content;
    const nextContent = Array.isArray(content) ? this.replaceBlocks(content) : content;
    const toolUseResult = this.replaceToolUseResult(row.toolUseResult);
    const liveToolUseResult = this.replaceToolUseResult(row.tool_use_result);
    if (nextContent === content && toolUseResult === row.toolUseResult && liveToolUseResult === row.tool_use_result) {
      return row;
    }
    return {
      ...row,
      ...(nextContent !== content ? { message: { ...row.message, content: nextContent } } : {}),
      ...(toolUseResult !== row.toolUseResult ? { toolUseResult } : {}),
      ...(liveToolUseResult !== row.tool_use_result ? { tool_use_result: liveToolUseResult } : {}),
    };
  }

  /** The block's stored picture: a block already replaced, or a base64 one stored now. */
  private imageOf(block: unknown): StoredImage | null {
    const image = readBase64Image(block);
    return readStoredImage(block) ?? (image && this.store(image));
  }

  /** The stored pictures among the blocks, in order. */
  imagesOf(blocks: unknown[]): StoredImage[] {
    return blocks.map((block) => this.imageOf(block)).filter((image): image is StoredImage => image !== null);
  }

  /**
   * Splits a `tool_result`'s content into its text and its pictures. A string
   * is text. An array loses its image blocks, listed in `images`; the rest is
   * serialized as it always was, and nothing at all when only pictures were there.
   * A result sent without content (the API allows it) is empty text.
   */
  split(content: unknown): ToolResultParts {
    if (typeof content === 'string') return { content, images: [] };
    if (!Array.isArray(content)) return { content: JSON.stringify(content) ?? '', images: [] };
    const rest = content.filter((block) => !isImageBlock(block));
    return { content: rest.length > 0 ? JSON.stringify(rest) : '', images: this.imagesOf(content) };
  }
}

let defaultStore: TranscriptImageStore | null = null;

/** The store for `~/.cloudcli/assets`, made on first use so the home folder is read when it is needed. */
export function transcriptImageStore(): TranscriptImageStore {
  // Its thumbnail is made in the background, so it is ready by the time the picture is drawn.
  defaultStore ??= new TranscriptImageStore(getGlobalImageAssetsDir(), (name, file) => imageThumbnails().prepare(name, file));
  return defaultStore;
}
