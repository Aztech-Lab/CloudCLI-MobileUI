import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';

/**
 * Pictures a tool returned (a `Read` of a screenshot, a browser tool's capture),
 * kept as files so base64 never leaves the server (docs/fork/TOOL_IMAGES.md).
 *
 * Claude Code records such a picture as a base64 `image` block inside the
 * `tool_result`. Each one is written once to the global assets folder under a
 * content-addressed name, and the row carries only that name, which the client
 * loads through `GET /api/assets/images/:filename`.
 */

/** One stored picture. `path` is the asset's file name, the shape the chat's image loader takes. */
export type ToolImage = { path: string };

/** A tool result's text, as before, and the pictures taken out of it. */
export type ToolResultParts = { content: string; images: ToolImage[] };

/** File extension for each media type the Messages API accepts in an image block; nothing else is stored. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

type Base64Image = { mediaType: string; data: string };

/** The block's picture when it is a well-formed base64 image block, else null. Transcript rows are external input. */
function readBase64Image(block: unknown): Base64Image | null {
  if (!block || typeof block !== 'object') {
    return null;
  }
  const { type, source } = block as { type?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown } };
  if (type !== 'image' || source?.type !== 'base64') {
    return null;
  }
  const { media_type: mediaType, data } = source;
  return typeof mediaType === 'string' && typeof data === 'string' && data ? { mediaType, data } : null;
}

const isImageBlock = (block: unknown): boolean =>
  Boolean(block && typeof block === 'object' && (block as { type?: unknown }).type === 'image');

/**
 * Writes pictures into one folder, each once. The name is the SHA-256 of the
 * base64 text, so the same picture seen again (a reload, a second screenshot of
 * an unchanged page) maps to the same file and writes nothing.
 */
export class ToolImageStore {
  /** Names known to be on disk, so a picture seen before costs one hash and no `stat`. */
  private readonly stored = new Set<string>();

  /** The block object a picture came from, so the same row read twice in one pass hashes once. */
  private readonly byBlock = new WeakMap<object, ToolImage | null>();

  constructor(private readonly dir: string) {}

  /** The stored picture for an image block, or null when its media type is not one we keep. */
  save(block: object): ToolImage | null {
    if (!this.byBlock.has(block)) {
      this.byBlock.set(block, this.write(readBase64Image(block)));
    }
    return this.byBlock.get(block) ?? null;
  }

  private write(image: Base64Image | null): ToolImage | null {
    const extension = image && EXTENSIONS[image.mediaType];
    if (!image || !extension) {
      return null;
    }

    const name = `tool-${createHash('sha256').update(image.data).digest('hex')}.${extension}`;
    if (!this.stored.has(name)) {
      const target = path.join(this.dir, name);
      if (!existsSync(target)) {
        mkdirSync(this.dir, { recursive: true });
        // Written aside and renamed, so the route never serves half a file.
        const incoming = `${target}.${process.pid}.incoming`;
        writeFileSync(incoming, Buffer.from(image.data, 'base64'));
        renameSync(incoming, target);
      }
      this.stored.add(name);
    }
    return { path: name };
  }

  /**
   * Splits a `tool_result`'s content into its text and its pictures. A string
   * is text. An array loses its image blocks, each stored and listed in
   * `images`; the rest is serialized as it always was, and nothing at all when
   * only pictures were there.
   */
  split(content: unknown): ToolResultParts {
    if (typeof content === 'string') {
      return { content, images: [] };
    }
    if (!Array.isArray(content)) {
      return { content: JSON.stringify(content), images: [] };
    }

    const rest = content.filter((block) => !isImageBlock(block));
    const images = content
      .filter(isImageBlock)
      .map((block) => this.save(block as object))
      .filter((image): image is ToolImage => image !== null);
    return { content: rest.length > 0 ? JSON.stringify(rest) : '', images };
  }
}

let defaultStore: ToolImageStore | null = null;

/** The store for `~/.cloudcli/assets`, made on first use so the home folder is read when it is needed. */
export function toolImageStore(): ToolImageStore {
  defaultStore ??= new ToolImageStore(getGlobalImageAssetsDir());
  return defaultStore;
}
