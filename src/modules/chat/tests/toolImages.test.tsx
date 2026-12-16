import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import { shouldHideToolResult } from '@/modules/chat/tools/configs/toolConfigs';
import ToolImages from '@/modules/chat/transcript/ToolImages';

const image = vi.fn();
vi.mock('@/shared/api', () => ({
  api: { assets: { image: (...args: unknown[]) => image(...args) } },
}));

/**
 * A picture a tool returned shows as a thumbnail loaded from the assets route by its stored
 * name, keeps its height while it loads, and opens full size on a tap (docs/fork/TOOL_IMAGES.md).
 */

const OBJECT_URL = 'blob:tool-image';
// jsdom has no object URLs; stubbed for the whole file, as in markdownImage.test.tsx.
URL.createObjectURL = vi.fn(() => OBJECT_URL);
URL.revokeObjectURL = vi.fn();

beforeEach(() => image.mockReset());

test('a thumbnail loads by its stored name and opens full size on a tap', async () => {
  image.mockResolvedValue({ ok: true, blob: async () => new Blob(['png']) });
  const { container } = render(<ToolImages images={[{ path: 'tool-abc.png' }]} />);

  assert.equal(container.querySelector('[data-slot="tool-image"]')?.getAttribute('data-state'), 'loading');
  const thumbnail = await screen.findByRole('img');
  assert.equal(thumbnail.getAttribute('src'), OBJECT_URL);
  assert.equal(image.mock.calls[0][0], 'tool-abc.png');

  fireEvent.click(thumbnail);
  assert.ok(screen.getByRole('dialog'), 'the lightbox opens');
});

test('a picture the server no longer has says so in place of the thumbnail', async () => {
  image.mockResolvedValue({ ok: false });
  const { container } = render(<ToolImages images={[{ path: 'tool-gone.png' }]} />);

  await waitFor(() => assert.equal(container.querySelector('[data-slot="tool-image"]')?.getAttribute('data-state'), 'failed'));
  assert.equal(screen.queryByRole('img'), null);
});

test('a result that was only pictures shows no empty text row; a failed one still shows', () => {
  const images = [{ path: 'tool-abc.png' }];
  assert.equal(shouldHideToolResult('mcp__browser__screenshot', { content: '', images }), true);
  assert.equal(shouldHideToolResult('mcp__browser__screenshot', { content: 'saved', images }), false);
  assert.equal(shouldHideToolResult('mcp__browser__screenshot', { content: '', images, isError: true }), false);
});
