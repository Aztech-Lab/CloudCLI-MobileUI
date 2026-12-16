import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import { ThumbnailUrls } from '@/modules/chat/hooks/useImageThumbnail';
import { shouldHideToolResult } from '@/modules/chat/tools/configs/toolConfigs';
import ChatMessageImages from '@/modules/chat/transcript/ChatMessageImages';
import ToolImages from '@/modules/chat/transcript/ToolImages';

const image = vi.fn();
const thumbnail = vi.fn();
vi.mock('@/shared/api', () => ({
  api: { assets: { image: (...args: unknown[]) => image(...args), thumbnail: (...args: unknown[]) => thumbnail(...args) } },
}));

/**
 * A picture stored from the transcript, a tool's or one you attached, shows as the server's small
 * copy in a tile already sized from the picture's dimensions, and fetches the full file only when
 * opened. A collapsed run of many pictures folds the rest behind "+N" (docs/fork/TOOL_IMAGES.md).
 */

// jsdom has no object URLs; stubbed for the whole file, as in markdownImage.test.tsx.
let urls = 0;
URL.createObjectURL = vi.fn(() => `blob:tool-image-${++urls}`);
URL.revokeObjectURL = vi.fn();

const ok = () => ({ ok: true, blob: async () => new Blob(['png']) });

beforeEach(() => {
  image.mockReset();
  thumbnail.mockReset();
  vi.mocked(URL.revokeObjectURL).mockClear();
});

test('the transcript loads the small copy; the full file only when the picture is opened', async () => {
  thumbnail.mockResolvedValue(ok());
  image.mockResolvedValue(ok());
  const { container } = render(<ToolImages images={[{ path: 'tool-abc.png' }]} />);

  assert.equal(container.querySelector('[data-slot="tool-image"]')?.getAttribute('data-state'), 'loading');
  const shown = await screen.findByRole('img');
  assert.match(shown.getAttribute('src') ?? '', /^blob:tool-image-/);
  assert.equal(thumbnail.mock.calls[0][0], 'tool-abc.png');
  assert.equal(image.mock.calls.length, 0, 'no full file for a thumbnail');

  fireEvent.click(shown);
  assert.ok(screen.getByRole('dialog'), 'the lightbox opens at once, on the small copy');
  await waitFor(() => assert.equal(image.mock.calls[0]?.[0], 'tool-abc.png'));
});

test('a picture the server no longer has says so in place of the thumbnail', async () => {
  thumbnail.mockResolvedValue({ ok: false });
  const { container } = render(<ToolImages images={[{ path: 'tool-gone.png' }]} />);

  await waitFor(() => assert.equal(container.querySelector('[data-slot="tool-image"]')?.getAttribute('data-state'), 'failed'));
  assert.equal(screen.queryByRole('img'), null);
});

test('a tile takes its final width from the size of the picture before any byte arrives', async () => {
  let land: (value: ReturnType<typeof ok>) => void = () => {};
  thumbnail.mockReturnValue(new Promise((resolve) => { land = resolve; }));
  const wide = { path: 'img-wide.png', width: 1600, height: 400 };
  const { container, rerender } = render(<ToolImages images={[wide]} />);

  const tile = () => container.querySelector('[data-slot="tool-image"]') as HTMLElement;
  assert.equal(tile().getAttribute('data-state'), 'loading');
  assert.equal(tile().style.width, '480px', '120px tall at 4:1');
  land(ok());
  await screen.findByRole('img');
  assert.equal(tile().style.width, '480px', 'the loaded tile keeps it');

  rerender(<ToolImages images={[wide]} layout="strip" />);
  assert.equal(tile().style.width, '104px', 'a collapsed strip caps a wide one');
});

test('your own picture read back from the transcript draws the small copy; one just attached loads whole', async () => {
  thumbnail.mockResolvedValue(ok());
  image.mockResolvedValue(ok());
  const { container } = render(
    <ChatMessageImages images={[{ path: 'img-mine.png', width: 800, height: 600, name: 'mine.png' }, { data: 'data:image/png;base64,QUJD', name: 'new.png' }]} />,
  );

  await waitFor(() => assert.equal(screen.getAllByRole('img').length, 2));
  const stored = container.querySelector('[data-slot="message-image"]') as HTMLElement;
  assert.equal(stored.style.width, '112px', 'a square tile');
  assert.deepEqual(thumbnail.mock.calls.map(([name]) => name), ['img-mine.png']);
  assert.equal(image.mock.calls.length, 0);
});

test('a run of more pictures than the limit shows the first ones and "+N", which opens the run', async () => {
  thumbnail.mockResolvedValue(ok());
  const onMore = vi.fn();
  const images = Array.from({ length: 6 }, (_, i) => ({ path: `tool-run-${i}.png` }));
  const { container } = render(<ToolImages images={images} limit={4} onMore={onMore} />);

  await waitFor(() => assert.equal(screen.getAllByRole('img').length, 3));
  const more = container.querySelector('[data-slot="tool-images-more"]') as HTMLElement;
  assert.equal(more.textContent, '+3');
  assert.equal(thumbnail.mock.calls.length, 3, 'folded pictures are not loaded');
  fireEvent.click(more);
  assert.equal(onMore.mock.calls.length, 1);
});

test('a run within the limit shows every picture and no "+N"', async () => {
  thumbnail.mockResolvedValue(ok());
  const images = Array.from({ length: 4 }, (_, i) => ({ path: `tool-four-${i}.png` }));
  const { container } = render(<ToolImages images={images} limit={4} onMore={() => {}} />);

  await waitFor(() => assert.equal(screen.getAllByRole('img').length, 4));
  assert.equal(container.querySelector('[data-slot="tool-images-more"]'), null);
});

test('one fetch per picture, shared; the least recently used are let go past capacity', async () => {
  const fetchBlob = vi.fn(async (name: string) => (name === 'bad' ? null : new Blob([name])));
  const cache = new ThumbnailUrls(2, fetchBlob);

  const [a1, a2] = await Promise.all([cache.get('a'), cache.get('a')]);
  assert.equal(a1, a2);
  assert.equal(cache.peek('a'), a1);
  assert.equal(fetchBlob.mock.calls.length, 1);

  await cache.get('b');
  await cache.get('a'); // a is now the most recent
  await cache.get('c'); // evicts b
  assert.equal(cache.peek('b'), undefined);
  assert.equal(cache.peek('a'), a1);
  await waitFor(() => assert.equal(vi.mocked(URL.revokeObjectURL).mock.calls.length, 1));

  assert.equal(await cache.get('bad'), null);
  await cache.get('bad');
  assert.equal(fetchBlob.mock.calls.filter(([name]) => name === 'bad').length, 2, 'a failure is asked again');
});

test('a result that was only pictures shows no empty text row; a failed one still shows', () => {
  const images = [{ path: 'tool-abc.png' }];
  assert.equal(shouldHideToolResult('mcp__browser__screenshot', { content: '', images }), true);
  assert.equal(shouldHideToolResult('mcp__browser__screenshot', { content: 'saved', images }), false);
  assert.equal(shouldHideToolResult('mcp__browser__screenshot', { content: '', images, isError: true }), false);
});
