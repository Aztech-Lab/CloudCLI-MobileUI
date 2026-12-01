/**
 * [local] Downscales large photos before they are uploaded. The Claude API
 * resizes any image whose long edge is over about 1568 px, so the bytes of a
 * 12 MP phone photo beyond that only cost time on a slow connection. See
 * docs/fork/ATTACHMENT_UPLOADS.md.
 */

export const DOWNSCALE = {
  /** The long edge a downscaled image gets; headroom above the API's 1568 px. */
  maxEdge: 2048,
  /** A file this small costs little to send, so it is never decoded. */
  minBytes: 512 * 1024,
  jpegQuality: 0.9,
} as const;

/** Photo formats worth re-encoding. GIF may be animated, SVG is vector, WebP is already small. */
const DOWNSCALABLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/heic', 'image/heif']);

type Size = { readonly width: number; readonly height: number };

/** Whether a file may be downscaled at all, before anything is decoded. */
export const isDownscaleCandidate = (file: Pick<File, 'type' | 'size'>): boolean => (
  DOWNSCALABLE_TYPES.has(file.type.toLowerCase()) && file.size > DOWNSCALE.minBytes
);

/** The size to draw an image at, or null when it is small enough already. */
export const planDownscale = ({ width, height }: Size, maxEdge: number = DOWNSCALE.maxEdge): Size | null => {
  const scale = maxEdge / Math.max(width, height);
  return scale >= 1
    ? null
    : { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

/** PNG stays PNG only when it needs its transparency; everything else becomes JPEG. */
export const outputTypeFor = (sourceType: string, hasTransparency: boolean): 'image/png' | 'image/jpeg' => (
  sourceType === 'image/png' && hasTransparency ? 'image/png' : 'image/jpeg'
);

/** `photo.HEIC` → `photo.jpg`: the name follows the new format. */
export const renameForType = (name: string, type: 'image/png' | 'image/jpeg'): string => {
  const stem = name.replace(/\.[^./\\]+$/, '') || 'image';
  return `${stem}.${type === 'image/png' ? 'png' : 'jpg'}`;
};

const hasTransparentPixel = (pixels: Uint8ClampedArray): boolean => {
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    if (pixels[alpha] < 255) {
      return true;
    }
  }
  return false;
};

/**
 * Decodes through an <img>: it applies the EXIF orientation (Safari 13.1+,
 * Chrome 81+), so what gets drawn is already upright, and Safari decodes HEIC
 * there. Null when the browser cannot decode the file.
 */
const decodeImage = async (file: File): Promise<HTMLImageElement | null> => {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  const decoded = await image.decode().then(() => true, () => false);
  URL.revokeObjectURL(url);
  return decoded ? image : null;
};

const encode = (canvas: HTMLCanvasElement, type: string): Promise<Blob | null> => (
  new Promise((resolve) => canvas.toBlob(resolve, type, DOWNSCALE.jpegQuality))
);

/**
 * The file to upload for an attached file: a large photo redrawn at a long
 * edge of `DOWNSCALE.maxEdge`, or the file itself when it is not a photo, is
 * small, cannot be decoded here, or would not get smaller. Never rejects.
 */
export async function prepareAttachment(file: File): Promise<File> {
  if (!isDownscaleCandidate(file)) {
    return file;
  }
  const image = await decodeImage(file);
  const target = image && planDownscale({ width: image.naturalWidth, height: image.naturalHeight });
  if (!image || !target) {
    return file;
  }
  const canvas = document.createElement('canvas');
  canvas.width = target.width;
  canvas.height = target.height;
  // Null when the browser is out of canvas memory (iOS caps it): send the original.
  const context = canvas.getContext('2d');
  if (!context) {
    return file;
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, target.width, target.height);
  const type = outputTypeFor(
    file.type.toLowerCase(),
    file.type.toLowerCase() === 'image/png'
      && hasTransparentPixel(context.getImageData(0, 0, target.width, target.height).data),
  );
  const blob = await encode(canvas, type);
  return blob && blob.size < file.size
    ? new File([blob], renameForType(file.name, type), { type, lastModified: file.lastModified })
    : file;
}
