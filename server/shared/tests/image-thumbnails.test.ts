import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

import sharp from 'sharp';

import { THUMBNAIL_BOX, ImageThumbnails } from '@/shared/image-thumbnails.js';

/**
 * The transcript draws a small copy of each stored picture, made once and
 * kept; work is queued two at a time, and a picture someone is waiting for
 * goes first (docs/fork/TOOL_IMAGES.md). Synthetic data only.
 */

const withFolder = async (run: (dir: string) => Promise<void>) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'thumbnails-'));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const screenshot = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 242, g: 106, b: 150 } } }).png().toBuffer();

test('a screenshot gets a WebP copy that fits the thumbnail box, made once', async () => {
  await withFolder(async (dir) => {
    const source = path.join(dir, 'img-abc.png');
    writeFileSync(source, await screenshot(1568, 980));
    const thumbnails = new ImageThumbnails(path.join(dir, 'thumbnails'));

    const states = await Promise.all([thumbnails.ensure('img-abc.png', source), thumbnails.ensure('img-abc.png', source, true)]);
    assert.deepEqual(states, ['ready', 'ready']);
    const file = thumbnails.fileFor('img-abc.png');
    assert.equal(file, path.join(dir, 'thumbnails', 'img-abc.png.webp'));

    const meta = await sharp(file).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.height, THUMBNAIL_BOX.height);
    assert.equal(meta.width, Math.round((1568 * THUMBNAIL_BOX.height) / 980));

    const made = statSync(file).mtimeMs;
    await new ImageThumbnails(path.join(dir, 'thumbnails')).ensure('img-abc.png', source);
    assert.equal(statSync(file).mtimeMs, made, 'found on disk, not made again');
  });
});

test('a picture smaller than the box is not enlarged', async () => {
  await withFolder(async (dir) => {
    const source = path.join(dir, 'img-small.png');
    writeFileSync(source, await screenshot(200, 100));
    const thumbnails = new ImageThumbnails(path.join(dir, 'thumbnails'));
    await thumbnails.ensure('img-small.png', source);
    const meta = await sharp(thumbnails.fileFor('img-small.png')).metadata();
    assert.deepEqual([meta.width, meta.height], [200, 100]);
  });
});

test('a missing picture and a broken one each say so', async () => {
  await withFolder(async (dir) => {
    writeFileSync(path.join(dir, 'img-broken.png'), 'not a png');
    const thumbnails = new ImageThumbnails(path.join(dir, 'thumbnails'));
    assert.equal(await thumbnails.ensure('img-gone.png', path.join(dir, 'img-gone.png')), 'missing');
    assert.equal(await thumbnails.ensure('img-broken.png', path.join(dir, 'img-broken.png')), 'unreadable');
  });
});

test('queued work runs a bounded number at a time, and a picture someone waits for jumps the queue', async () => {
  await withFolder(async (dir) => {
    const names = ['a', 'b', 'c'].map((id) => `img-${id}.png`);
    for (const name of names) writeFileSync(path.join(dir, name), await screenshot(800, 500));
    // One slot, asked in order a, b, c: a takes the slot, and c, once someone waits for it, goes before b.
    const thumbnails = new ImageThumbnails(path.join(dir, 'thumbnails'), 1);

    const finished: string[] = [];
    const jobs = names.map((name) => thumbnails.ensure(name, path.join(dir, name)).then(() => { finished.push(name); }));
    await Promise.all([...jobs, thumbnails.ensure('img-c.png', path.join(dir, 'img-c.png'), true)]);
    assert.deepEqual(finished, ['img-a.png', 'img-c.png', 'img-b.png']);
  });
});

test('a disk error fails the request that waits for it; one made ahead of time logs it and is asked again later', async () => {
  await withFolder(async (dir) => {
    const source = path.join(dir, 'img-abc.png');
    writeFileSync(source, await screenshot(40, 30));
    // The thumbnail folder's place is taken by a file, so it cannot be made.
    writeFileSync(path.join(dir, 'thumbnails'), '');
    const thumbnails = new ImageThumbnails(path.join(dir, 'thumbnails'));

    await assert.rejects(thumbnails.ensure('img-abc.png', source), { code: /^E[A-Z]+$/ });

    const warn = mock.method(console, 'warn', () => {});
    thumbnails.prepare('img-abc.png', source);
    await thumbnails.settled();
    warn.mock.restore();
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0].arguments[0]), /img-abc\.png.*\bE[A-Z]+\b/);

    rmSync(path.join(dir, 'thumbnails'));
    assert.equal(await thumbnails.ensure('img-abc.png', source), 'ready', 'nothing failed is remembered');
  });
});
