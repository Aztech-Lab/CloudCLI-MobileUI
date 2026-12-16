import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

import express from 'express';
import sharp from 'sharp';

// The routes serve ~/.cloudcli/assets, so HOME points at a fixture before anything reads it.
const fixtureHome = mkdtempSync(path.join(os.tmpdir(), 'assets-routes-'));
const previousHome = process.env.HOME;
process.env.HOME = fixtureHome;

const { default: assetsRouter } = await import('@/modules/assets/assets.routes.js');
const { imageThumbnails } = await import('@/shared/image-thumbnails.js');

/**
 * A stored picture's file and its thumbnail are served with how long the
 * browser may keep them: for good when the name is the content's hash, not at
 * all otherwise, and never an error (docs/fork/TOOL_IMAGES.md). Synthetic data only.
 */

const assets = path.join(fixtureHome, '.cloudcli', 'assets');
const STORED = `img-${'a'.repeat(40)}.png`;
const BROKEN = `img-${'b'.repeat(40)}.png`;
const GONE = `img-${'c'.repeat(40)}.png`;
const UPLOADED = '1765900000000-123-shot.png';
const KEEP = 'private, max-age=31536000, immutable';

let base = '';
let server: ReturnType<express.Express['listen']>;

before(async () => {
  mkdirSync(assets, { recursive: true });
  const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 30, g: 30, b: 30 } } }).png().toBuffer();
  writeFileSync(path.join(assets, STORED), png);
  writeFileSync(path.join(assets, UPLOADED), png);
  writeFileSync(path.join(assets, BROKEN), 'not a png');

  const app = express();
  app.use('/api/assets', assetsRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/assets`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  await imageThumbnails().settled();
  process.env.HOME = previousHome;
  rmSync(fixtureHome, { recursive: true, force: true });
});

const get = async (route: string) => {
  const response = await fetch(`${base}/${route}`);
  return { status: response.status, cache: response.headers.get('cache-control'), type: response.headers.get('content-type'), body: Buffer.from(await response.arrayBuffer()) };
};

test('a picture named by its hash is kept for good; an upload and a missing one are not kept', async () => {
  const stored = await get(`images/${STORED}`);
  assert.equal(stored.status, 200);
  assert.equal(stored.cache, KEEP);

  const uploaded = await get(`images/${UPLOADED}`);
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.cache, 'no-store');

  const gone = await get(`images/${GONE}`);
  assert.equal(gone.status, 404);
  assert.equal(gone.cache, 'no-store');
});

test('a thumbnail is a WebP kept for good; a broken, missing or non-picture name answers an error that is not kept', async () => {
  const thumbnail = await get(`thumbnails/${STORED}`);
  assert.equal(thumbnail.status, 200);
  assert.equal(thumbnail.type, 'image/webp');
  assert.equal(thumbnail.cache, KEEP);
  assert.equal(thumbnail.body.subarray(8, 12).toString('latin1'), 'WEBP');

  for (const [route, status] of [[`thumbnails/${BROKEN}`, 415], [`thumbnails/${GONE}`, 404], ['thumbnails/notes.txt', 400]] as const) {
    const failed = await get(route);
    assert.equal(failed.status, status, route);
    assert.equal(failed.cache, 'no-store', route);
  }
});
