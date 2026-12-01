import { useCallback, useState } from 'react';
import type { ClipboardEvent } from 'react';
import { useDropzone } from 'react-dropzone';

import { useAttachmentUploadStore } from '@/modules/chat/attachments/useAttachmentUploads';
import { MAX_CHAT_ATTACHMENT_COUNT, MAX_CHAT_ATTACHMENT_SIZE_BYTES } from '@/shared/constants';
import type { AttachmentRejection } from '@/shared/types';

const imagesOf = (files: File[]): File[] => files.filter((file) => file.type.startsWith('image/'));

/**
 * Splits an attach attempt into the files that fit and the ones refused, in the
 * order given: too large first, then too many once the free slots run out.
 */
function admitAttachments(
  files: File[],
  attachedCount: number,
): { accepted: File[]; rejections: AttachmentRejection[] } {
  let freeSlots = Math.max(0, MAX_CHAT_ATTACHMENT_COUNT - attachedCount);
  const accepted: File[] = [];
  const rejections: AttachmentRejection[] = [];
  files.forEach((file) => {
    const fileName = file.name || 'Unknown file';
    if (file.size > MAX_CHAT_ATTACHMENT_SIZE_BYTES) {
      rejections.push({ fileName, reason: 'too-large' });
    } else if (freeSlots === 0) {
      rejections.push({ fileName, reason: 'too-many' });
    } else {
      freeSlots -= 1;
      accepted.push(file);
    }
  });
  return { accepted, rejections };
}

/**
 * The composer's attachments: the files attached to the next send, the files
 * the latest attempt refused, and the three ways in (picker, drag-and-drop,
 * paste), which all pass through one admission check. [local] Each attached
 * file starts uploading at once (`attachmentUploads`), so a send rarely waits.
 */
export function useComposerAttachments() {
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  // Files the latest attach attempt refused. They never become attachments, so
  // the composer lists them in their own notice; without it a refused file just
  // vanishes from a multi-file pick. Each attempt replaces the notice, so it
  // always describes the latest one.
  const [attachmentRejections, setAttachmentRejections] = useState<AttachmentRejection[]>([]);
  const attachmentUploads = useAttachmentUploadStore(attachedFiles);

  const attachFiles = useCallback((files: File[]) => {
    const { accepted, rejections } = admitAttachments(files, attachedFiles.length);
    setAttachmentRejections(rejections);
    if (accepted.length > 0) {
      setAttachedFiles((previous) => [...previous, ...accepted]);
    }
  }, [attachedFiles]);

  const removeAttachment = useCallback((index: number) => {
    setAttachedFiles((previous) => previous.filter((_, currentIndex) => currentIndex !== index));
  }, []);

  const dismissAttachmentRejections = useCallback(() => {
    setAttachmentRejections([]);
  }, []);

  // One call for the whole paste: the free-slot count is read once per call, so
  // attaching the images one by one would let a paste overfill the composer.
  const handlePaste = useCallback((event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(event.clipboardData.items);
    const pastedImages = items
      .filter((item) => item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (pastedImages.length > 0) {
      attachFiles(pastedImages);
      return;
    }
    if (items.length === 0) {
      const imageFiles = imagesOf(Array.from(event.clipboardData.files));
      if (imageFiles.length > 0) {
        attachFiles(imageFiles);
      }
    }
  }, [attachFiles]);

  // No `maxSize` / `maxFiles` here: react-dropzone would set those files aside
  // before `onDrop` (and `maxFiles` refuses the whole drop, not just the extra
  // files), so `admitAttachments` applies both limits itself and reports them.
  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDrop: attachFiles,
    noClick: true,
    noKeyboard: true,
  });

  return {
    attachedFiles,
    setAttachedFiles,
    attachmentUploads,
    removeAttachment,
    attachmentRejections,
    dismissAttachmentRejections,
    handlePaste,
    getRootProps,
    getInputProps,
    isDragActive,
    openAttachmentPicker: open,
  };
}
