import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ChatImage } from '@/shared/types';
import { cn } from '@/shared/utils';
import { ImageLightbox, useChatImageSrc } from '@/modules/chat/transcript/ChatMessageImages';

/**
 * One picture a tool returned, as a thumbnail of a fixed height: while it loads the box keeps
 * that height, so the transcript never jumps when it arrives, only the width settles. A tap opens
 * it full size.
 */
function ToolImage({ image }: { image: ChatImage }) {
  const { t } = useTranslation('chat');
  const { src, failed } = useChatImageSrc(image);
  const [expanded, setExpanded] = useState(false);
  const alt = t('toolImages.alt');

  if (failed) {
    return (
      <div data-slot="tool-image" data-state="failed" className="flex h-[120px] w-[120px] items-center justify-center rounded-lg border border-border/50 bg-muted px-2 text-center text-[11px] text-muted-foreground">
        {t('toolImages.unavailable')}
      </div>
    );
  }
  if (!src) {
    return <div data-slot="tool-image" data-state="loading" className="h-[120px] w-[160px] animate-pulse rounded-lg border border-border/50 bg-muted" />;
  }
  return (
    <>
      <button
        type="button"
        data-slot="tool-image"
        onClick={() => setExpanded(true)}
        aria-label={t('misc.expandImage', { name: alt })}
        className="block max-w-full overflow-hidden rounded-lg border border-border/50 focus:outline-none focus:ring-2 focus:ring-primary/60"
      >
        <img src={src} alt={alt} className="h-[120px] w-auto max-w-full cursor-zoom-in object-cover" />
      </button>
      {expanded && <ImageLightbox src={src} alt={alt} onClose={() => setExpanded(false)} />}
    </>
  );
}

/**
 * The pictures tools returned (a Read of a screenshot, a browser tool's capture), shown where the
 * call is: under a collapsed activity line for the whole run, under the tool's own row when the
 * run is open (docs/fork/TOOL_IMAGES.md). Each loads only while its row is mounted, which the
 * transcript's lazy rows limit to the stretch near the screen.
 */
function ToolImages({ images, className }: { images: ChatImage[]; className?: string }) {
  return (
    <div data-slot="tool-images" className={cn('flex flex-wrap gap-2 py-1', className)}>
      {images.map((image) => <ToolImage key={image.path} image={image} />)}
    </div>
  );
}

export default memo(ToolImages);
