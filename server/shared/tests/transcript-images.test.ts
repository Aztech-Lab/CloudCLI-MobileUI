import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import sharp from 'sharp';

import { imageSize, TranscriptImageStore } from '@/shared/transcript-images.js';

/**
 * Every picture in a transcript row is stored once, by content, and the row
 * keeps its name and size in place of its base64 (docs/fork/TOOL_IMAGES.md).
 * Synthetic data only.
 */

// 1x1 transparent PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const image = (data: string, mediaType = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });

const withStore = async (run: (store: TranscriptImageStore, dir: string, written: string[]) => Promise<void>) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'transcript-images-'));
  const written: string[] = [];
  try {
    await run(new TranscriptImageStore(dir, (name) => written.push(name)), dir, written);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('a string result is text, with no pictures', async () => {
  await withStore(async (store) => {
    assert.deepEqual(store.split('plain output'), { content: 'plain output', images: [] });
  });
});

test('a picture leaves the content and is written once, named by its content, with its size', async () => {
  await withStore(async (store, dir, written) => {
    const { content, images } = store.split([image(PNG)]);
    assert.equal(content, '', 'a result that was only a picture has no text left');
    assert.equal(images.length, 1);
    assert.match(images[0].path, /^img-[0-9a-f]{40}\.png$/);
    assert.deepEqual([images[0].width, images[0].height], [1, 1]);
    assert.deepEqual(await readFile(path.join(dir, images[0].path)), Buffer.from(PNG, 'base64'));
    assert.deepEqual(written, [images[0].path], 'told once, so its thumbnail gets made');

    // The same picture in a fresh block, even in a new process, maps to the same file and writes nothing new.
    assert.deepEqual(new TranscriptImageStore(dir, (name) => written.push(name)).split([image(PNG)]).images, images);
    assert.deepEqual(await readdir(dir), [images[0].path]);
    assert.equal(written.length, 1);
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

test('a row keeps names, never base64: in the prompt, in tool results and in the structured result', async () => {
  await withStore(async (store) => {
    const prompt = {
      type: 'user',
      uuid: 'u1',
      message: { role: 'user', content: [{ type: 'text', text: 'look' }, image(PNG)] },
    };
    const read = {
      type: 'user',
      uuid: 'u2',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [image(PNG)] }] },
      toolUseResult: { type: 'image', file: { base64: PNG, type: 'image/png', originalSize: 70 } },
    };
    const mcp = {
      type: 'user',
      uuid: 'u3',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: [image(PNG)] }] },
      tool_use_result: [{ type: 'text', text: 'saved' }, image(PNG)],
    };

    const prepared = [prompt, read, mcp].map((row) => store.withStoredImages(row));
    for (const row of prepared) {
      assert.ok(!JSON.stringify(row).includes(PNG), `${row.uuid} holds no base64`);
    }
    const [name] = store.imagesOf(prepared[0].message.content).map((stored) => stored.path);
    assert.deepEqual(prepared[0].message.content[1], { type: 'image', source: { type: 'stored', path: name, width: 1, height: 1 } });
    assert.deepEqual(prepared[1].toolUseResult, { type: 'image', file: { type: 'image/png', originalSize: 70 } });
    assert.deepEqual(store.split(prepared[1].message.content[0].content).images, [{ path: name, width: 1, height: 1 }]);
    assert.equal(prepared[2].tool_use_result[0].text, 'saved');

    assert.ok(JSON.stringify(read).includes(PNG), 'the row read is left as it was');
    for (const row of prepared) {
      assert.equal(store.withStoredImages(row), row, 'a prepared row passes through as is');
    }
    const plain = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } };
    assert.equal(store.withStoredImages(plain), plain, 'a row with no pictures is the same row');
  });
});

test('sizes come from the header of each kind the Messages API takes', async () => {
  const pixels = (channels: 3 | 4) => sharp({ create: { width: 37, height: 21, channels, background: { r: 200, g: 10, b: 90, alpha: 0.5 } } });
  const cases: Array<[string, string, Promise<Buffer>]> = [
    ['png', 'image/png', pixels(3).png().toBuffer()],
    ['jpeg', 'image/jpeg', pixels(3).jpeg().toBuffer()],
    ['gif', 'image/gif', pixels(3).gif().toBuffer()],
    ['webp lossy', 'image/webp', pixels(3).webp().toBuffer()],
    ['webp lossless', 'image/webp', pixels(3).webp({ lossless: true }).toBuffer()],
    ['webp extended (alpha)', 'image/webp', pixels(4).webp().toBuffer()],
  ];
  for (const [kind, mediaType, bytes] of cases) {
    assert.deepEqual(imageSize(mediaType, await bytes), { width: 37, height: 21 }, kind);
  }
  assert.equal(imageSize('image/png', Buffer.from('not a picture')), null);
});
