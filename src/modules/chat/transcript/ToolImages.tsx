import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ChatImage } from '@/shared/types';
import { cn } from '@/shared/utils';
import { isStoredImage } from '@/modules/chat/hooks/useImageThumbnail';
import StoredImage from '@/modules/chat/transcript/StoredImage';

/**
 * The two ways pictures sit in the transcript. `row`: under the tool that returned them, 120px
 * tall, wrapping. `strip`: under a collapsed run, a one-line glimpse of 72px tiles that never
 * wraps; a tile is capped at 104px wide (a 16:10 screenshot loses a sliver at its sides), so four
 * tiles fit the 466px Duo screen. Every tile's height includes its border, so a picture, its
 * placeholder and "+N" line up.
 */
type Layout = 'row' | 'strip';
const TILES: Record<Layout, { list: string; height: number; maxWidth?: number; more: string }> = {
  row: { list: 'flex-wrap', height: 120, more: 'h-[120px] w-[88px] text-sm' },
  strip: { list: 'flex-nowrap overflow-hidden', height: 72, maxWidth: 104, more: 'h-[72px] w-12 text-xs' },
};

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
  const stored = images.filter(isStoredImage);
  const folded = limit !== undefined && stored.length > limit;
  const shown = folded ? stored.slice(0, limit - 1) : stored;
  const tile = TILES[layout];
  const alt = t('toolImages.alt');
  return (
    <div data-slot="tool-images" data-layout={layout} className={cn('flex gap-2 py-1', tile.list, className)}>
      {shown.map((image) => (
        <StoredImage
          key={image.path}
          image={image}
          alt={alt}
          slot="tool-image"
          height={tile.height}
          maxWidth={tile.maxWidth}
          failedLabel={t('toolImages.unavailable')}
          className="rounded-lg"
        />
      ))}
      {folded && (
        <button
          type="button"
          data-slot="tool-images-more"
          onClick={onMore}
          aria-label={t('toolImages.more', { count: stored.length })}
          className={cn('flex shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted font-medium tabular-nums text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus:ring-2 focus:ring-primary/60', tile.more)}
        >
          +{stored.length - shown.length}
        </button>
      )}
    </div>
  );
}

export default memo(ToolImages);
