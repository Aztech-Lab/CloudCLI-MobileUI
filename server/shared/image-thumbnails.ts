import { promises as fs } from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';

import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';

/**
 * Small copies of stored pictures, for drawing them in the transcript
 * (docs/fork/TOOL_IMAGES.md).
 *
 * The chat shows a screenshot 72 or 120px tall; the file itself is often a
 * 1568px PNG of a megabyte or more. A thumbnail is made once, kept in
 * `assets/thumbnails/`, and served from there after; the full picture is
 * fetched only when opened.
 *
 * A new picture's thumbnail is queued the moment the picture is stored
 * (shared/transcript-images.ts), so it is usually ready before anyone asks;
 * the assets route asks for the rest when they are first drawn. Work runs two
 * at a time on one libvips thread each, so a session full of new screenshots
 * never takes the machine, and a picture someone is waiting for goes first.
 */

/**
 * The box a thumbnail fits inside. 320px tall covers the 120px tile at the
 * densest screens it runs on (a Duo is 2.625x); the width cap keeps a very
 * wide capture from growing past what a row can show.
 */
export const THUMBNAIL_BOX = { height: 320, width: 960 } as const;
const WEBP_QUALITY = 78;
const PARALLEL_JOBS = 2;

/** Raster types a thumbnail can be cut from. SVG is drawn as is and never reaches here. */
const RASTER = /\.(png|jpe?g|gif|webp)$/i;

export const canThumbnail = (name: string): boolean => RASTER.test(name);

export type ThumbnailState = 'ready' | 'missing' | 'unreadable';

// libvips's operation cache helps repeated edits of one image; each thumbnail
// is a one-off, so the cache would only hold memory. One thread per job: the
// parallelism is the queue's, and stays bounded.
sharp.cache(false);
sharp.concurrency(1);

const exists = (file: string) => fs.access(file).then(() => true, () => false);

const WEBP = '.webp';

/** The names in a thumbnail folder that have their thumbnail; a half-written `.incoming` file is not one. */
const listMade = (dir: string): Promise<Set<string>> =>
  fs.readdir(dir).then(
    (files) => new Set(files.filter((file) => file.endsWith(WEBP)).map((file) => file.slice(0, -WEBP.length))),
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return new Set<string>();
      throw error;
    },
  );

type Job = { done: Promise<ThumbnailState>; ticket: () => void };

export class ImageThumbnails {
  /**
   * Names whose thumbnail is on disk, so a request for one needs no `stat`.
   * The folder is listed once, on first use, and the set kept up to date after;
   * every call waits on that one listing, so jobs queue in the order asked for.
   */
  private made: Promise<Set<string>> | null = null;
  private readonly jobs = new Map<string, Job>();
  /** Jobs waiting for a slot, front first. */
  private readonly queue: Array<() => void> = [];
  private running = 0;
  /** Work `prepare` started that nobody awaits, from its first step on. */
  private readonly ahead = new Set<Promise<void>>();

  constructor(private readonly dir: string, private readonly parallel = PARALLEL_JOBS) {}

  /** Where the thumbnail of the picture named `name` is, once it is made. */
  fileFor(name: string): string {
    return path.join(this.dir, `${name}.webp`);
  }

  /**
   * Makes the thumbnail of `source`, the stored picture named `name`, unless
   * it exists. `urgent` (someone is waiting to draw it) puts it, or its queued
   * job, ahead of the rest.
   */
  async ensure(name: string, source: string, urgent = false): Promise<ThumbnailState> {
    // A failed listing is not kept: the next call lists again.
    this.made ??= listMade(this.dir).catch((error: unknown) => {
      this.made = null;
      throw error;
    });
    const made = await this.made;
    if (made.has(name)) {
      return 'ready';
    }
    const job = this.jobs.get(name) ?? this.enqueue(name, source, made);
    if (urgent) this.toFront(job.ticket);
    return job.done;
  }

  /**
   * Queues the thumbnail of a picture just stored, so it is ready before it is
   * first drawn. Nobody waits on it: a disk error is logged, and the route
   * makes the thumbnail again when the picture is drawn.
   */
  prepare(name: string, source: string): void {
    const work: Promise<void> = this.ensure(name, source)
      .then(() => {}, (error: unknown) => {
        console.warn(`[Thumbnails] Could not make ${name} ahead of time: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => this.ahead.delete(work));
    this.ahead.add(work);
  }

  /** Resolves once the work `prepare` queued is done, for a caller about to remove the folder. */
  async settled(): Promise<void> {
    while (this.ahead.size > 0) {
      await Promise.all(this.ahead);
    }
  }

  private enqueue(name: string, source: string, made: Set<string>): Job {
    let ticket!: () => void;
    const slot = new Promise<void>((resolve) => { ticket = resolve; });
    const done = slot
      .then(() => this.render(source, this.fileFor(name)))
      .then((state) => {
        if (state === 'ready') made.add(name);
        return state;
      })
      .finally(() => {
        this.jobs.delete(name);
        this.running -= 1;
        this.pump();
      });
    const job = { done, ticket };
    this.jobs.set(name, job);
    this.queue.push(ticket);
    this.pump();
    return job;
  }

  /** Moves a waiting job to the front; one already running stays as it is. */
  private toFront(ticket: () => void): void {
    const at = this.queue.indexOf(ticket);
    if (at > 0) {
      this.queue.splice(at, 1);
      this.queue.unshift(ticket);
    }
  }

  private pump(): void {
    while (this.running < this.parallel && this.queue.length > 0) {
      this.running += 1;
      this.queue.shift()!();
    }
  }

  /** Writes the thumbnail aside and renames it in, so a reader never sees half a file. */
  private async render(source: string, target: string): Promise<ThumbnailState> {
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
      return (await exists(source)) ? 'unreadable' : 'missing';
    }
    await fs.rename(incoming, target);
    return 'ready';
  }
}

let defaultThumbnails: ImageThumbnails | null = null;

/** The thumbnails of `~/.cloudcli/assets`, made on first use so the home folder is read when it is needed. */
export function imageThumbnails(): ImageThumbnails {
  defaultThumbnails ??= new ImageThumbnails(path.join(getGlobalImageAssetsDir(), 'thumbnails'));
  return defaultThumbnails;
}
