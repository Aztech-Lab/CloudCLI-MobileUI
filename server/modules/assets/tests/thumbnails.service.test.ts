import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import sharp from 'sharp';

import { THUMBNAIL_BOX, ThumbnailStore } from '@/modules/assets/services/thumbnails.service.js';

/**
 * The transcript draws a small copy of each stored picture, made on first
 * request and kept; a name outside the folder, a missing file and a file that
 * is not an image each get their own answer (docs/fork/TOOL_IMAGES.md).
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
    writeFileSync(path.join(dir, 'tool-abc.png'), await screenshot(1568, 980));
    const store = new ThumbnailStore(dir);

    const [first, second] = await Promise.all([store.thumbnail('tool-abc.png'), store.thumbnail('tool-abc.png')]);
    assert.equal(first.status, 'found');
    assert.deepEqual(second, first);
    const file = (first as { file: string }).file;
    assert.equal(file, path.join(dir, 'thumbnails', 'tool-abc.png.webp'));

    const meta = await sharp(file).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.height, THUMBNAIL_BOX.height);
    assert.equal(meta.width, Math.round((1568 * THUMBNAIL_BOX.height) / 980));

    const made = statSync(file).mtimeMs;
    await store.thumbnail('tool-abc.png');
    assert.equal(statSync(file).mtimeMs, made, 'served from disk, not made again');
  });
});

test('a picture smaller than the box is not enlarged', async () => {
  await withFolder(async (dir) => {
    writeFileSync(path.join(dir, 'tool-small.png'), await screenshot(200, 100));
    const result = await new ThumbnailStore(dir).thumbnail('tool-small.png');
    const meta = await sharp((result as { file: string }).file).metadata();
    assert.deepEqual([meta.width, meta.height], [200, 100]);
  });
});

test('names outside the folder, missing files and broken images each say so', async () => {
  await withFolder(async (dir) => {
    writeFileSync(path.join(dir, 'tool-broken.png'), 'not a png');
    writeFileSync(path.join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const store = new ThumbnailStore(dir);

    assert.equal((await store.thumbnail('../secret.png')).status, 'invalid');
    assert.equal((await store.thumbnail('logo.svg')).status, 'invalid');
    assert.equal((await store.thumbnail('tool-gone.png')).status, 'missing');
    assert.equal((await store.thumbnail('tool-broken.png')).status, 'unreadable');
  });
});
