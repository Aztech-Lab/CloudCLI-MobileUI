import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ChatImage } from '@/shared/types';
import { cn } from '@/shared/utils';
import { ImageLightbox, useChatImageSrc } from '@/modules/chat/transcript/ChatMessageImages';
import { useToolThumbnail } from '@/modules/chat/hooks/useToolThumbnail';

/** The server's thumbnail box (server/modules/assets/services/thumbnails.service.ts). */
const THUMBNAIL_BOX = { height: 320, width: 960 };

/** Width and height of a loaded thumbnail. */
type Size = { width: number; height: number };

/**
 * The picture opened full size. It opens at once on the thumbnail, already in the page, and the
 * full file loads behind it; when that arrives the same box sharpens. A thumbnail that hit the
 * box was cut down, so the full picture is bigger and fills the lightbox: the box is sized to that
 * from the first frame. A thumbnail under the box is the picture at its own size, so it is left to
 * size itself, and nothing moves either way. The full file is let go on close.
 */
function ToolImageViewer({ image, thumbnail, size, alt, onClose }: { image: ChatImage; thumbnail: string; size: Size; alt: string; onClose: () => void }) {
  const { src } = useChatImageSrc(image);
  const cutDown = size.height >= THUMBNAIL_BOX.height || size.width >= THUMBNAIL_BOX.width;
  return <ImageLightbox src={src ?? thumbnail} alt={alt} onClose={onClose} aspectRatio={cutDown ? size.width / size.height : undefined} />;
}

/**
 * The two ways pictures sit in the transcript. `row`: under the tool that returned them, 120px
 * tall, wrapping. `strip`: under a collapsed run, a one-line glimpse of 72px tiles that never
 * wraps; a tile is capped at 104px wide (a 16:10 screenshot loses a sliver at its sides), so four
 * tiles fit the 466px Duo screen. Every tile's height includes its border, so a picture, its
 * placeholder and "+N" line up.
 */
type Layout = 'row' | 'strip';
const TILES: Record<Layout, { list: string; frame: string; loading: string; failed: string; more: string }> = {
  row: {
    list: 'flex-wrap',
    frame: 'h-[120px] max-w-full',
    loading: 'h-[120px] w-[160px]',
    failed: 'h-[120px] w-[120px] text-[11px]',
    more: 'h-[120px] w-[88px] text-sm',
  },
  strip: {
    list: 'flex-nowrap overflow-hidden',
    frame: 'h-[72px] max-w-[104px]',
    loading: 'h-[72px] w-[104px]',
    failed: 'h-[72px] w-[72px] text-[10px]',
    more: 'h-[72px] w-12 text-xs',
  },
};

/**
 * One picture a tool returned, drawn from the server's small copy at a fixed height: while it
 * loads the box keeps that height, so the transcript never jumps when it arrives, only the width
 * settles. A tap opens it full size.
 */
function ToolImage({ image, layout }: { image: ChatImage; layout: Layout }) {
  const { t } = useTranslation('chat');
  const { src, failed } = useToolThumbnail(image.path ?? '');
  const [size, setSize] = useState<Size | null>(null);
  const [expanded, setExpanded] = useState(false);
  const alt = t('toolImages.alt');
  const tile = TILES[layout];

  if (failed) {
    return (
      <div data-slot="tool-image" data-state="failed" className={cn('flex shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted px-2 text-center text-muted-foreground', tile.failed)}>
        {t('toolImages.unavailable')}
      </div>
    );
  }
  if (!src) {
    return <div data-slot="tool-image" data-state="loading" className={cn('shrink-0 animate-pulse rounded-lg border border-border/50 bg-muted', tile.loading)} />;
  }
  return (
    <>
      <button
        type="button"
        data-slot="tool-image"
        onClick={() => setExpanded(true)}
        aria-label={t('misc.expandImage', { name: alt })}
        className={cn('block shrink-0 overflow-hidden rounded-lg border border-border/50 focus:outline-none focus:ring-2 focus:ring-primary/60', tile.frame)}
      >
        <img
          src={src}
          alt={alt}
          decoding="async"
          onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          className="h-full w-auto max-w-full cursor-zoom-in object-cover"
        />
      </button>
      {expanded && (
        <ToolImageViewer image={image} thumbnail={src} size={size ?? THUMBNAIL_BOX} alt={alt} onClose={() => setExpanded(false)} />
      )}
    </>
  );
}

/**
 * The pictures tools returned (a Read of a screenshot, a browser tool's capture), shown where the
 * call is: under a collapsed activity line for the whole run, under the tool's own row when the
 * run is open (docs/fork/TOOL_IMAGES.md). Each loads only while its row is mounted, which the
 * transcript's lazy rows limit to the stretch near the screen.
 *
 * With `limit`, a run of many pictures shows its first `limit - 1` and a tile for the rest, which
 * calls `onMore` (the activity line opens the run, where each picture sits under its own row).
 * Folded pictures are not loaded.
 */
function ToolImages({ images, className, layout = 'row', limit, onMore }: { images: ChatImage[]; className?: string; layout?: Layout; limit?: number; onMore?: () => void }) {
  const { t } = useTranslation('chat');
  const folded = limit !== undefined && images.length > limit;
  const shown = folded ? images.slice(0, limit - 1) : images;
  const rest = images.length - shown.length;
  const tile = TILES[layout];
  return (
    <div data-slot="tool-images" data-layout={layout} className={cn('flex gap-2 py-1', tile.list, className)}>
      {shown.map((image) => <ToolImage key={image.path} image={image} layout={layout} />)}
      {folded && (
        <button
          type="button"
          data-slot="tool-images-more"
          onClick={onMore}
          aria-label={t('toolImages.more', { count: images.length })}
          className={cn('flex shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted font-medium tabular-nums text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus:ring-2 focus:ring-primary/60', tile.more)}
        >
          +{rest}
        </button>
      )}
    </div>
  );
}

export default memo(ToolImages);
