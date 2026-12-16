import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import type { ChatImage } from '@/shared/types';
import { cn } from '@/shared/utils';
import { useChatImageSrc } from '@/modules/chat/hooks/useChatImageSrc';
import { useImageThumbnail } from '@/modules/chat/hooks/useImageThumbnail';
import ImageLightbox from '@/modules/chat/transcript/ImageLightbox';

type StoredPicture = ChatImage & { path: string };

/**
 * The picture opened full size. It opens at once on the thumbnail, already in the page, sized to
 * the box the full picture will fill (the server sent its size), and the full file loads behind
 * it; when that arrives the same box sharpens. The full file is let go on close.
 */
function StoredImageViewer({ image, thumbnail, alt, onClose }: { image: StoredPicture; thumbnail: string; alt: string; onClose: () => void }) {
  const { src } = useChatImageSrc(image);
  const size = image.width && image.height ? { width: image.width, height: image.height } : undefined;
  return <ImageLightbox src={src ?? thumbnail} alt={alt} onClose={onClose} size={size} />;
}

/**
 * One picture stored from a transcript (a tool's or yours, docs/fork/TOOL_IMAGES.md), drawn from
 * the server's small copy in a tile of a fixed height. The server sends the picture's size with
 * its name, so the tile has its final width before any byte arrives: nothing moves when the
 * thumbnail lands. `square` crops it to a square instead; `maxWidth` caps a wide one. A tap opens
 * it full size.
 */
export default function StoredImage({ image, alt, slot, height, maxWidth, square = false, failedLabel, className, imageClassName }: {
  image: StoredPicture;
  alt: string;
  /** `data-slot` of the tile. */
  slot: string;
  height: number;
  maxWidth?: number;
  square?: boolean;
  failedLabel: string;
  /** The tile's frame: corners, border, shadow. */
  className?: string;
  imageClassName?: string;
}) {
  const { t } = useTranslation('chat');
  const { src, failed } = useImageThumbnail(image.path);
  const [open, setOpen] = useState(false);

  const ratio = image.width && image.height ? image.width / image.height : undefined;
  const natural = square ? height : ratio && Math.round(height * ratio);
  // Without a size (a JPEG whose header sits past the part the server reads), the picture sets the width.
  const width = natural && maxWidth ? Math.min(natural, maxWidth) : natural;
  const box: CSSProperties = { height, width, maxWidth: maxWidth ?? '100%' };
  const frame = cn('shrink-0 overflow-hidden border border-border/50', className);

  if (failed) {
    return (
      <div data-slot={slot} data-state="failed" style={{ ...box, width: width ?? height }} className={cn(frame, 'flex items-center justify-center bg-muted px-2 text-center text-[11px] text-muted-foreground')}>
        {failedLabel}
      </div>
    );
  }
  if (!src) {
    return <div data-slot={slot} data-state="loading" style={{ ...box, width: width ?? Math.round(height * 4 / 3) }} className={cn(frame, 'animate-pulse bg-muted')} />;
  }
  return (
    <>
      <button
        type="button"
        data-slot={slot}
        onClick={() => setOpen(true)}
        aria-label={t('misc.expandImage', { name: alt })}
        style={box}
        className={cn(frame, 'block focus:outline-none focus:ring-2 focus:ring-primary/60')}
      >
        <img
          src={src}
          alt={alt}
          decoding="async"
          className={cn('h-full max-w-full cursor-zoom-in object-cover', width ? 'w-full' : 'w-auto', imageClassName)}
        />
      </button>
      {open && <StoredImageViewer image={image} thumbnail={src} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}
