/**
 * [local] The composer's preview of an attached picture, drawn once at the size it is shown.
 *
 * Shown as the original instead (a 12 MP photo, a Retina screenshot), the browser repaints the
 * 80 px chip from the full picture whenever the composer repaints, which is on every keystroke.
 * On a Mac such a repaint may need the picture decoded again (WebKit decodes large images
 * asynchronously, Chrome rasterizes on the GPU), and the frame painted meanwhile has no picture,
 * so the chip blinks while you type. A copy at the chip's pixel size is cheap to paint and never
 * leaves a frame empty. See docs/fork/ATTACHMENT_UPLOADS.md.
 */

import { decodeImage } from '@/modules/chat/attachments/decodeImage';

/** The chip's edge in CSS pixels (`h-20 w-20`). */
export const THUMBNAIL_CSS_EDGE = 80;

/** GIF may be animated and SVG is vector: both are shown as they are. */
const AS_IS_TYPES = new Set(['image/gif', 'image/svg+xml']);

type Size = { readonly width: number; readonly height: number };

/** The centred square of the picture that `object-cover` shows, in source pixels. */
type Crop = { readonly x: number; readonly y: number; readonly side: number };

/** The square to draw a picture's thumbnail from, or null when it is small enough to show as it is. */
export const planThumbnail = ({ width, height }: Size, edge: number): Crop | null => {
  const side = Math.min(width, height);
  return side <= edge ? null : { x: (width - side) / 2, y: (height - side) / 2, side };
};

/** The chip's edge in device pixels: sharp on a Retina screen, capped at 3x. */
export const thumbnailEdge = (devicePixelRatio: number): number => (
  Math.round(THUMBNAIL_CSS_EDGE * Math.min(devicePixelRatio, 3))
);

/**
 * A square PNG of `edge` device pixels for an attached picture, or null when the picture is
 * shown as it is: a GIF or SVG, small already, or a format this browser cannot decode.
 */
export async function attachmentThumbnail(file: File, edge: number): Promise<Blob | null> {
  if (AS_IS_TYPES.has(file.type.toLowerCase())) {
    return null;
  }
  const image = await decodeImage(file);
  const crop = image && planThumbnail({ width: image.naturalWidth, height: image.naturalHeight }, edge);
  if (!image || !crop) {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = edge;
  canvas.height = edge;
  // Null when the browser is out of canvas memory (iOS caps it): show the original.
  const context = canvas.getContext('2d');
  if (!context) {
    return null;
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, crop.x, crop.y, crop.side, crop.side, 0, 0, edge, edge);
  // PNG keeps a screenshot's transparency; at this size it is a few dozen KB.
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
