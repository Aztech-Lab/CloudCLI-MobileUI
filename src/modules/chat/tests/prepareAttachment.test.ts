import { describe, expect, it } from 'vitest';

import {
  DOWNSCALE,
  isDownscaleCandidate,
  outputTypeFor,
  planDownscale,
  renameForType,
} from '@/modules/chat/attachments/prepareAttachment';

// [local] The downscale decision. The drawing itself needs a real canvas and
// is checked in headless Chrome (docs/fork/ATTACHMENT_UPLOADS.md).

const LARGE = DOWNSCALE.minBytes + 1;

describe('which files are considered', () => {
  it.each([
    ['image/jpeg', true],
    ['image/png', true],
    ['image/heic', true],
    ['image/HEIF', true],
    ['image/gif', false],
    ['image/webp', false],
    ['image/svg+xml', false],
    ['application/pdf', false],
    ['text/plain', false],
  ])('%s → %s', (type, expected) => {
    expect(isDownscaleCandidate({ type, size: LARGE })).toBe(expected);
  });

  it('never decodes a small photo: it costs little to send', () => {
    expect(isDownscaleCandidate({ type: 'image/jpeg', size: DOWNSCALE.minBytes })).toBe(false);
  });
});

describe('the size it is drawn at', () => {
  it('leaves an image whose long edge is within the limit as it is', () => {
    expect(planDownscale({ width: 2048, height: 1536 })).toBeNull();
    expect(planDownscale({ width: 1179, height: 2556 }, 2556)).toBeNull();
    expect(planDownscale({ width: 640, height: 480 })).toBeNull();
  });

  it('scales a 12 MP landscape photo to a long edge of 2048, keeping its aspect', () => {
    expect(planDownscale({ width: 4032, height: 3024 })).toEqual({ width: 2048, height: 1536 });
  });

  it('scales a portrait photo by its height', () => {
    expect(planDownscale({ width: 3024, height: 4032 })).toEqual({ width: 1536, height: 2048 });
  });

  it('never rounds a thin edge down to zero', () => {
    expect(planDownscale({ width: 20000, height: 4 })).toEqual({ width: 2048, height: 1 });
  });
});

describe('the format it is written in', () => {
  it('keeps PNG only for transparency', () => {
    expect(outputTypeFor('image/png', true)).toBe('image/png');
    expect(outputTypeFor('image/png', false)).toBe('image/jpeg');
    expect(outputTypeFor('image/jpeg', false)).toBe('image/jpeg');
    expect(outputTypeFor('image/heic', true)).toBe('image/jpeg');
  });

  it('renames the file after its new format', () => {
    expect(renameForType('IMG_0001.HEIC', 'image/jpeg')).toBe('IMG_0001.jpg');
    expect(renameForType('shot.png', 'image/png')).toBe('shot.png');
    expect(renameForType('scan.final.png', 'image/jpeg')).toBe('scan.final.jpg');
    expect(renameForType('noextension', 'image/jpeg')).toBe('noextension.jpg');
    expect(renameForType('.png', 'image/jpeg')).toBe('image.jpg');
  });
});
