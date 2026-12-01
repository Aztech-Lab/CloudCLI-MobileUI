import UploadRing from '@/modules/chat/attachments/UploadRing';
import type { AttachmentUploads } from '@/modules/chat/attachments/attachmentUploads';
import { useUploadProgress } from '@/modules/chat/attachments/useAttachmentUploads';

type UploadWaitRingProps = {
  uploads: AttachmentUploads;
  files: readonly File[];
};

/**
 * [local] Rendered by ChatComposer inside the send key while a send waits on
 * its uploads: one ring for all the files being sent. Its own component, so
 * the progress re-renders the ring and not the composer.
 */
export default function UploadWaitRing({ uploads, files }: UploadWaitRingProps) {
  return <UploadRing progress={useUploadProgress(uploads, files)} className="h-[18px] w-[18px]" />;
}
