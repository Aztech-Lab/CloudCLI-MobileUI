import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ToolImageStore } from '@/shared/tool-images.js';

/**
 * Pictures a tool returned are stored once, by content, and the result keeps only their names
 * (docs/fork/TOOL_IMAGES.md). Synthetic data only.
 */

// 1x1 transparent PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const image = (data: string, mediaType = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });

const withStore = async (run: (store: ToolImageStore, dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tool-images-'));
  try {
    await run(new ToolImageStore(dir), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('a string result is text, with no pictures', async () => {
  await withStore(async (store) => {
    assert.deepEqual(store.split('plain output'), { content: 'plain output', images: [] });
  });
});

test('a picture leaves the content and is written once, named by its content', async () => {
  await withStore(async (store, dir) => {
    const { content, images } = store.split([image(PNG)]);
    assert.equal(content, '', 'a result that was only a picture has no text left');
    assert.equal(images.length, 1);
    assert.match(images[0].path, /^tool-[0-9a-f]{64}\.png$/);
    assert.deepEqual(await readFile(path.join(dir, images[0].path)), Buffer.from(PNG, 'base64'));

    // The same picture in a fresh block (a reload) maps to the same file and writes nothing new.
    assert.deepEqual(new ToolImageStore(dir).split([image(PNG)]).images, images);
    assert.deepEqual(await readdir(dir), [images[0].path]);
  });
});

test('text blocks stay as they always were; only the image blocks leave', async () => {
  await withStore(async (store) => {
    const text = { type: 'text', text: 'Screenshot of the page' };
    const { content, images } = store.split([text, image(PNG)]);
    assert.equal(content, JSON.stringify([text]));
    assert.equal(images.length, 1);
    assert.ok(!content.includes(PNG), 'no base64 is left in the text');
  });
});

test('a picture of a media type the Messages API does not take is dropped, not stored', async () => {
  await withStore(async (store, dir) => {
    assert.deepEqual(store.split([image('PHN2Zz48L3N2Zz4=', 'image/svg+xml')]), { content: '', images: [] });
    assert.deepEqual(store.split([{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }]), { content: '', images: [] });
    assert.deepEqual(await readdir(dir).catch(() => []), []);
  });
});
