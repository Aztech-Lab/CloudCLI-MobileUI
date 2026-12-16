import { promises as fs } from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import { resolveImageAssetFile } from '@/modules/assets/services/image-assets.service.js';
import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';

/**
 * Small copies of stored pictures, for the transcript (docs/fork/TOOL_IMAGES.md).
 *
 * The chat shows a tool's screenshot 120px tall; the file itself is often a
 * 1568px PNG of a megabyte or more. Sending that to draw a thumbnail costs the
 * download and about 6 MB of decoded bitmap per picture. A thumbnail is made
 * the first time it is asked for, kept next to the assets in `thumbnails/`,
 * and served from there after; the full picture is fetched only when opened.
 */

/**
 * The box a thumbnail fits inside. 320px tall covers the 120px display at the
 * densest screens it runs on (a Duo is 2.625x); the width cap keeps a very
 * wide capture from growing past what a row can show.
 */
export const THUMBNAIL_BOX = { height: 320, width: 960 } as const;
const WEBP_QUALITY = 78;

/** Raster types a thumbnail can be cut from. SVG is drawn as is and never reaches here. */
const RASTER = /\.(png|jpe?g|gif|webp)$/i;

export type ThumbnailLookup =
  | { status: 'invalid' }
  | { status: 'missing' }
  | { status: 'unreadable' }
  | { status: 'found'; file: string };

// libvips's operation cache helps repeated edits of one image; each thumbnail is
// a one-off, so the cache would only hold memory.
sharp.cache(false);

const exists = (file: string) => fs.access(file).then(() => true, () => false);

export class ThumbnailStore {
  /** Thumbnails being made, so pictures asked for at once are each decoded once. */
  private readonly pending = new Map<string, Promise<boolean>>();

  constructor(private readonly assetsDir: string) {}

  /** The thumbnail file for a stored picture, made now if it does not exist yet. */
  async thumbnail(filename: string): Promise<ThumbnailLookup> {
    const source = resolveImageAssetFile(filename, this.assetsDir);
    if (!source || !RASTER.test(filename)) {
      return { status: 'invalid' };
    }
    const target = path.join(this.assetsDir, 'thumbnails', `${path.basename(source)}.webp`);
    if (await exists(target)) {
      return { status: 'found', file: target };
    }
    if (!(await exists(source))) {
      return { status: 'missing' };
    }

    let job = this.pending.get(target);
    if (!job) {
      job = this.render(source, target).finally(() => this.pending.delete(target));
      this.pending.set(target, job);
    }
    return (await job) ? { status: 'found', file: target } : { status: 'unreadable' };
  }

  /** Writes the thumbnail aside and renames it in, so a reader never sees half a file. False when the picture cannot be decoded. */
  private async render(source: string, target: string): Promise<boolean> {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const incoming = `${target}.${process.pid}.incoming`;
    try {
      // The file is whatever a tool or an upload produced: a decode failure is an answer, not a crash.
      await sharp(source)
        .resize({ ...THUMBNAIL_BOX, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY })
        .toFile(incoming);
    } catch {
      await fs.rm(incoming, { force: true });
      return false;
    }
    await fs.rename(incoming, target);
    return true;
  }
}

let defaultStore: ThumbnailStore | null = null;

/** The store for `~/.cloudcli/assets`, made on first use so the home folder is read when it is needed. */
export function thumbnailStore(): ThumbnailStore {
  defaultStore ??= new ThumbnailStore(getGlobalImageAssetsDir());
  return defaultStore;
}
