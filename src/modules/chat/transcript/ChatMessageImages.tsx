import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ChatImage } from '@/shared/types';
import { useChatImageSrc } from '@/modules/chat/hooks/useChatImageSrc';
import { isStoredImage } from '@/modules/chat/hooks/useImageThumbnail';
import ImageLightbox from '@/modules/chat/transcript/ImageLightbox';
import StoredImage from '@/modules/chat/transcript/StoredImage';

type ChatMessageImagesProps = {
  images: ChatImage[];
  projectId?: string | null;
};

const TILE = 'rounded-xl shadow-sm';
const ZOOM = 'transition-transform duration-200 hover:scale-105';

/** A picture you just attached, loaded whole from where the upload put it (an absolute path) or inline. */
function AttachedImage({ image, alt, projectId }: { image: ChatImage; alt: string; projectId?: string | null }) {
  const { t } = useTranslation();
  const { src, failed } = useChatImageSrc(image, projectId);
  const [expanded, setExpanded] = useState(false);

  if (failed) {
    return (
      <div className="flex h-28 w-28 items-center justify-center rounded-xl border border-border/50 bg-muted px-2 text-center text-[10px] text-muted-foreground">
        {alt}
      </div>
    );
  }

  if (!src) {
    return <div className="h-28 w-28 animate-pulse rounded-xl border border-border/50 bg-muted" />;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={t('chat:misc.expandImage', { name: alt })}
        className={`block overflow-hidden border border-border/50 focus:outline-none focus:ring-2 focus:ring-primary/60 ${TILE}`}
      >
        <img src={src} alt={alt} className={`h-28 w-28 cursor-zoom-in object-cover ${ZOOM}`} />
      </button>
      {expanded && <ImageLightbox src={src} alt={alt} onClose={() => setExpanded(false)} />}
    </>
  );
}

/**
 * Image attachments for a user turn, rendered claude.ai-style: standalone
 * rounded square cards shown above the message bubble. Each thumbnail
 * expands to a fullscreen lightbox on click.
 *
 * A picture read back from the transcript is a stored name: its tile draws the
 * server's small copy and the full file loads only when opened, as a tool's
 * picture does (docs/fork/TOOL_IMAGES.md). One you just attached loads whole.
 *
 * Rendered by chat's MessageComponent for the images attached to a user turn.
 */
export default function ChatMessageImages({ images, projectId }: ChatMessageImagesProps) {
  if (!images || images.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap justify-end gap-2">
      {images.map((image, index) => {
        const alt = image.name || 'Attached image';
        return isStoredImage(image) ? (
          <StoredImage
            key={image.path}
            image={image}
            alt={alt}
            slot="message-image"
            height={112}
            square
            failedLabel={alt}
            className={TILE}
            imageClassName={ZOOM}
          />
        ) : (
          <AttachedImage key={image.path || image.name || index} image={image} alt={alt} projectId={projectId} />
        );
      })}
    </div>
  );
}
