import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import '@/modules/i18n';
import { planThumbnail, thumbnailEdge } from '@/modules/chat/attachments/attachmentThumbnail';
import { AttachmentUploads } from '@/modules/chat/attachments/attachmentUploads';
import ComposerAttachment from '@/modules/chat/composer/ComposerAttachment';

// [local] The composer chip shows a copy of an attached picture drawn at its size, never the
// original: repainting a full photo on every keystroke made the chip blink in Safari. The drawing
// needs a real canvas and was checked in WebKit and headless Chrome (docs/fork/ATTACHMENT_UPLOADS.md).

const thumbnail = vi.hoisted(() => ({ next: null as Blob | null, edges: [] as number[] }));
vi.mock('@/modules/chat/attachments/attachmentThumbnail', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  attachmentThumbnail: async (_file: File, edge: number) => {
    thumbnail.edges.push(edge);
    return thumbnail.next;
  },
}));

const urls = new Map<Blob, string>();
URL.createObjectURL = vi.fn((blob: Blob) => {
  const url = `blob:${urls.size + 1}`;
  urls.set(blob, url);
  return url;
});
URL.revokeObjectURL = vi.fn();

const uploads = new AttachmentUploads(async () => ({ ok: false, failure: 'error' }) as never, async (file) => file);

beforeEach(() => {
  urls.clear();
  thumbnail.edges.length = 0;
  vi.mocked(URL.revokeObjectURL).mockClear();
});

describe('the square it is drawn from', () => {
  it('takes the centred square object-cover shows', () => {
    expect(planThumbnail({ width: 4032, height: 3024 }, 240)).toEqual({ x: 504, y: 0, side: 3024 });
    expect(planThumbnail({ width: 1170, height: 2532 }, 240)).toEqual({ x: 0, y: 681, side: 1170 });
  });

  it('leaves a picture no bigger than the chip as it is', () => {
    expect(planThumbnail({ width: 240, height: 900 }, 240)).toBeNull();
    expect(planThumbnail({ width: 64, height: 64 }, 240)).toBeNull();
  });

  it('draws at the screen density, up to 3x', () => {
    expect(thumbnailEdge(1)).toBe(80);
    expect(thumbnailEdge(2)).toBe(160);
    expect(thumbnailEdge(3.5)).toBe(240);
  });
});

describe('the composer chip', () => {
  const photo = new File(['photo bytes'], 'photo.jpg', { type: 'image/jpeg' });

  it('shows the drawn copy, and the original only in the lightbox', async () => {
    const copy = new Blob(['small'], { type: 'image/png' });
    thumbnail.next = copy;
    render(<ComposerAttachment file={photo} uploads={uploads} onRemove={() => undefined} />);

    const img = await screen.findByRole('img', { name: 'photo.jpg' });
    expect(img.getAttribute('src')).toBe(urls.get(copy));
    expect(urls.has(photo)).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Expand photo.jpg' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe(urls.get(photo));
  });

  it('shows the file itself when it is not redrawn (a GIF, a small or undecodable picture)', async () => {
    thumbnail.next = null;
    render(<ComposerAttachment file={photo} uploads={uploads} onRemove={() => undefined} />);

    const img = await screen.findByRole('img', { name: 'photo.jpg' });
    expect(img.getAttribute('src')).toBe(urls.get(photo));
  });

  it('lets go of the thumbnail URL when the chip goes', async () => {
    thumbnail.next = new Blob(['small'], { type: 'image/png' });
    const { unmount } = render(<ComposerAttachment file={photo} uploads={uploads} onRemove={() => undefined} />);
    await screen.findByRole('img', { name: 'photo.jpg' });
    unmount();
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith(urls.get(thumbnail.next!)));
  });

  it('asks for the copy at the screen density', async () => {
    thumbnail.next = null;
    window.devicePixelRatio = 2;
    render(<ComposerAttachment file={photo} uploads={uploads} onRemove={() => undefined} />);
    await screen.findByRole('img', { name: 'photo.jpg' });
    expect(thumbnail.edges).toEqual([160]);
  });
});
