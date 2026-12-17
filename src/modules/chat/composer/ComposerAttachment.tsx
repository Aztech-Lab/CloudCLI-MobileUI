import { useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { FileIcon, RotateCwIcon, XIcon } from 'lucide-react';

import ImageLightbox from '@/modules/chat/transcript/ImageLightbox';
import UploadRing from '@/modules/chat/attachments/UploadRing';
import { attachmentThumbnail, thumbnailEdge } from '@/modules/chat/attachments/attachmentThumbnail';
import type { AttachmentUploads } from '@/modules/chat/attachments/attachmentUploads';
import { useAttachmentUpload } from '@/modules/chat/attachments/useAttachmentUploads';
import { useObjectUrl } from '@/modules/chat/hooks/useObjectUrl';
import { cn } from '@/shared/utils';

type ComposerAttachmentProps = {
  file: File;
  /** [local] Where this file's upload state lives; the chip shows it and retries a failure. */
  uploads: AttachmentUploads;
  onRemove: () => void;
};

const formatFileSize = (size: number) => {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};

// Keeps the focus (and the keyboard) in the composer: on iOS the blur would
// drop the lifted composer under the finger and the tap would miss.
const keepFocus = (event: MouseEvent) => event.preventDefault();

/**
 * Rendered by chat's ChatComposer for each pending attachment, showing its
 * thumbnail or file chip and remove control. [local] Also its upload: a ring
 * while it uploads, and a tap-to-retry when it failed.
 */
const ComposerAttachment = ({ file, uploads, onRemove }: ComposerAttachmentProps) => {
  const { t } = useTranslation('chat');
  // [local] What the chip shows: a copy drawn at its size, or the file itself when that is
  // shown as it is. Never the original photo: repainting that on every keystroke made the chip
  // blink on a Mac (attachmentThumbnail).
  const [shown, setShown] = useState<{ file: File; blob: Blob } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const upload = useAttachmentUpload(uploads, file);
  const isImage = file.type.startsWith('image/');
  const preview = useObjectUrl(isImage && shown?.file === file ? shown.blob : null);
  // The original, only while the lightbox shows it.
  const full = useObjectUrl(expanded ? file : null);
  const failed = upload?.status === 'failed';

  useEffect(() => {
    if (!isImage) {
      return;
    }
    let live = true;
    void attachmentThumbnail(file, thumbnailEdge(window.devicePixelRatio)).then((thumbnail) => {
      if (live) setShown({ file, blob: thumbnail ?? file });
    });
    return () => {
      live = false;
    };
  }, [file, isImage]);

  // Over the thumbnail or the file icon, fading in only if the upload is still
  // running after a moment (`animate-upload-reveal`).
  const progress = upload?.status === 'uploading' && (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-0 flex animate-upload-reveal items-center justify-center text-foreground',
        isImage ? 'rounded-xl bg-background/50' : 'rounded-lg bg-background/80',
      )}
    >
      <UploadRing progress={upload.progress} className={isImage ? 'h-6 w-6' : 'h-5 w-5'} />
    </div>
  );
  const retry = failed && (
    <button
      type="button"
      onMouseDown={keepFocus}
      onClick={() => uploads.retry(file)}
      aria-label={t('input.attachmentUpload.retry', { name: file.name })}
      data-slot="attachment-upload-retry"
      className={cn(
        // Error-text colours, as in AttachmentUploadNotice.
        'flex items-center justify-center text-red-600 focus:outline-none focus:ring-2 focus:ring-destructive/40 dark:text-red-400',
        isImage ? 'absolute inset-0 rounded-xl bg-background/60' : 'h-10 w-10 shrink-0 rounded-lg bg-destructive/10',
      )}
    >
      <RotateCwIcon className="h-5 w-5" aria-hidden />
    </button>
  );

  return (
    <div className="group relative max-w-full" data-slot="composer-attachment" data-upload={upload?.status}>
      {isImage ? (
        <>
          <button
            type="button"
            onClick={() => preview && setExpanded(true)}
            aria-label={`Expand ${file.name}`}
            className={cn(
              'block overflow-hidden rounded-xl border shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/60',
              failed ? 'border-destructive/60' : 'border-border/50',
            )}
          >
            {preview
              ? <img src={preview} alt={file.name} className="h-20 w-20 cursor-zoom-in object-cover" />
              : <div className="h-20 w-20 animate-pulse bg-muted" />}
          </button>
          {progress}
          {retry}
        </>
      ) : (
        <div className={cn(
          'flex h-20 w-56 max-w-full items-center gap-3 rounded-xl border bg-background/80 px-3 shadow-sm',
          failed ? 'border-destructive/60' : 'border-border/50',
        )}>
          {retry || (
            <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <FileIcon className="h-5 w-5" aria-hidden />
              {progress}
            </div>
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground" title={file.name}>{file.name}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{formatFileSize(file.size)}</p>
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={onRemove}
        className="absolute -right-1.5 -top-1.5 rounded-full border border-border/40 bg-background/90 p-1 text-foreground shadow-sm backdrop-blur transition-opacity hover:bg-background focus:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
        aria-label={`Remove ${file.name}`}
      >
        <XIcon className="h-3 w-3" aria-hidden />
      </button>
      {full && (
        <ImageLightbox src={full} alt={file.name} onClose={() => setExpanded(false)} />
      )}
    </div>
  );
};

export default ComposerAttachment;
