import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

// The store writes under ~/.cloudcli/assets and reads the home folder on first use, so HOME
// points at a fixture before anything calls it.
const fixtureHome = mkdtempSync(path.join(os.tmpdir(), 'claude-tool-images-'));
const previousHome = process.env.HOME;
process.env.HOME = fixtureHome;
after(() => {
  process.env.HOME = previousHome;
  rmSync(fixtureHome, { recursive: true, force: true });
});

const { ClaudeSessionsProvider } = await import('@/modules/providers/list/claude/claude-sessions.provider.js');

/**
 * A tool result's picture (a Read of a screenshot) reaches the client as a stored file's name,
 * never as base64 text. Synthetic data only.
 */

// 1x1 transparent PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('a tool result row carries its picture as a stored name, and its text without base64', () => {
  const [row] = new ClaudeSessionsProvider().normalizeMessage({
    type: 'user',
    uuid: 'u-img',
    timestamp: '2026-12-16T00:00:00.000Z',
    message: {
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'toolu_read_png',
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }],
      }],
    },
  }, 'claude-tool-images-1');

  assert.equal(row.kind, 'tool_result');
  assert.equal(row.content, '');
  const images = row.images as Array<{ path: string }>;
  assert.equal(images.length, 1);
  assert.deepEqual(readdirSync(path.join(fixtureHome, '.cloudcli', 'assets')), [images[0].path]);
});
