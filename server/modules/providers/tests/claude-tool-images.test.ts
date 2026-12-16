import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

// The store writes under ~/.cloudcli/assets and reads the home folder on first use, so HOME
// points at a fixture before anything calls it.
const fixtureHome = mkdtempSync(path.join(os.tmpdir(), 'claude-tool-images-'));
const previousHome = process.env.HOME;
process.env.HOME = fixtureHome;

const { ClaudeSessionsProvider } = await import('@/modules/providers/list/claude/claude-sessions.provider.js');
const { AppendOnlyJsonlRows } = await import('@/shared/append-only-jsonl.js');
const { imageThumbnails } = await import('@/shared/image-thumbnails.js');

after(async () => {
  // Storing a picture queues its thumbnail; the folder goes once that work is done.
  await imageThumbnails().settled();
  process.env.HOME = previousHome;
  rmSync(fixtureHome, { recursive: true, force: true });
});

/**
 * Every picture in a Claude transcript, a tool's or one you attached, reaches the client as a
 * stored file's name and size, never as base64; and the rows the history reader keeps between
 * reads hold no base64 either (docs/fork/TOOL_IMAGES.md). Synthetic data only.
 */

// 1x1 transparent PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } };
const NAME = /^img-[0-9a-f]{40}\.png$/;
const storedFiles = () => readdirSync(path.join(fixtureHome, '.cloudcli', 'assets'))
  .filter((name) => statSync(path.join(fixtureHome, '.cloudcli', 'assets', name)).isFile());

test('a live tool result row carries its picture as a stored name with its size, and its text without base64', async () => {
  const [row] = new ClaudeSessionsProvider().normalizeMessage({
    type: 'user',
    uuid: 'u-img',
    timestamp: '2026-12-16T00:00:00.000Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_read_png', content: [image] }] },
  }, 'claude-tool-images-1');

  assert.equal(row.kind, 'tool_result');
  assert.equal(row.content, '');
  const images = row.images as Array<{ path: string; width: number; height: number }>;
  assert.equal(images.length, 1);
  assert.match(images[0].path, NAME);
  assert.deepEqual([images[0].width, images[0].height], [1, 1]);
  assert.deepEqual(storedFiles(), [images[0].path]);

  await imageThumbnails().settled();
  assert.ok(existsSync(imageThumbnails().fileFor(images[0].path)), 'its thumbnail is made without anyone asking');
});

test('a picture you attached reaches your bubble as a stored name, not a data URL', () => {
  const rows = new ClaudeSessionsProvider().normalizeMessage({
    type: 'user',
    uuid: 'u-prompt',
    timestamp: '2026-12-16T00:00:01.000Z',
    message: { role: 'user', content: [{ type: 'text', text: 'what is wrong here?' }, image] },
  }, 'claude-tool-images-1');

  const withImages = rows.find((row) => Array.isArray(row.images));
  assert.ok(withImages, 'the prompt carries its picture');
  assert.deepEqual(withImages.images, [{ path: storedFiles()[0], width: 1, height: 1 }]);
  assert.ok(!JSON.stringify(rows).includes(PNG));
});

test('a history read sends names only, and the rows it keeps for the next read hold no base64', async () => {
  const sessionId = 'claude-tool-images-history';
  const transcript = path.join(fixtureHome, 'history.jsonl');
  const row = (uuid: string, parentUuid: string | null, type: string, content: unknown, extra = {}) => JSON.stringify({
    type, uuid, parentUuid, sessionId, timestamp: `2026-12-16T00:00:0${uuid.slice(-1)}.000Z`, message: { role: type, content }, ...extra,
  });
  writeFileSync(transcript, [
    row('r1', null, 'user', [{ type: 'text', text: 'read the screenshot' }, image]),
    row('r2', 'r1', 'assistant', [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/w/shot.png' } }]),
    // Claude Code keeps a Read picture's base64 a second time, in the structured result.
    row('r3', 'r2', 'user', [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [image] }], {
      toolUseResult: { type: 'image', file: { base64: PNG, type: 'image/png', originalSize: 70 } },
    }),
  ].join('\n') + '\n');

  const kept: unknown[] = [];
  const read = AppendOnlyJsonlRows.prototype.read;
  AppendOnlyJsonlRows.prototype.read = async function spyRead(this: InstanceType<typeof AppendOnlyJsonlRows>, file: string) {
    const rows = await read.call(this, file);
    kept.push(...rows);
    return rows;
  };
  try {
    const history = await new ClaudeSessionsProvider().fetchHistory(sessionId, { transcriptPath: transcript });
    assert.ok(!JSON.stringify(history).includes(PNG), 'the payload has no base64');
    const toolUse = history.messages.find((message) => message.kind === 'tool_use');
    assert.match(toolUse?.toolResult?.images?.[0]?.path ?? '', NAME);
    assert.ok(history.messages.some((message) => Array.isArray(message.images) && message.images.length === 1), 'your picture is on your bubble');
    assert.ok(kept.length > 0);
    assert.ok(!JSON.stringify(kept).includes(PNG), 'the kept rows have no base64');
  } finally {
    AppendOnlyJsonlRows.prototype.read = read;
  }
});
