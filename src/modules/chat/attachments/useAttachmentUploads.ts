import { useEffect, useState, useSyncExternalStore } from 'react';

import { AttachmentUploads } from '@/modules/chat/attachments/attachmentUploads';
import type { AttachmentUploadState } from '@/modules/chat/attachments/attachmentUploads';
import { xhrAttachmentTransport } from '@/modules/chat/attachments/xhrAttachmentTransport';

/**
 * [local] Used by useComposerAttachments: the composer's upload store, kept in
 * step with its attachment list. Uploads of files that leave the list stop,
 * and requests in flight restart when the app returns from the background.
 */
/** Every file goes as it was attached. */
const asAttached = async (file: File): Promise<File> => file;

export function useAttachmentUploadStore(attachedFiles: readonly File[]): AttachmentUploads {
  const [uploads] = useState(() => new AttachmentUploads(xhrAttachmentTransport, asAttached));

  useEffect(() => {
    uploads.sync(attachedFiles);
  }, [uploads, attachedFiles]);

  // The composer unmounts with its attachment list; nothing would show these uploads any more.
  useEffect(() => () => uploads.sync([]), [uploads]);

  useEffect(() => {
    const restartOnReturn = () => {
      if (document.visibilityState === 'visible') {
        uploads.restartInFlight();
      }
    };
    document.addEventListener('visibilitychange', restartOnReturn);
    window.addEventListener('pageshow', restartOnReturn);
    return () => {
      document.removeEventListener('visibilitychange', restartOnReturn);
      window.removeEventListener('pageshow', restartOnReturn);
    };
  }, [uploads]);

  return uploads;
}

/** One attachment's upload state; re-renders only when that state changes. */
export const useAttachmentUpload = (uploads: AttachmentUploads, file: File): AttachmentUploadState | null => (
  useSyncExternalStore(uploads.subscribe, () => uploads.stateOf(file))
);

/** Overall progress of the files a send waits on (see `AttachmentUploads.progressOf`). */
export const useUploadProgress = (uploads: AttachmentUploads, files: readonly File[]): number | null => (
  useSyncExternalStore(uploads.subscribe, () => uploads.progressOf(files))
);

/** The first failed upload among these files and how many failed. */
export const useUploadFailures = (
  uploads: AttachmentUploads,
  files: readonly File[],
): { first: AttachmentUploadState | null; count: number } => ({
  first: useSyncExternalStore(uploads.subscribe, () => uploads.firstFailure(files)),
  count: useSyncExternalStore(uploads.subscribe, () => uploads.failureCount(files)),
});
