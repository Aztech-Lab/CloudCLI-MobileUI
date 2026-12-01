import { useTranslation } from 'react-i18next';

import type { AttachmentUploads } from '@/modules/chat/attachments/attachmentUploads';
import { useUploadFailures } from '@/modules/chat/attachments/useAttachmentUploads';

type AttachmentUploadNoticeProps = {
  uploads: AttachmentUploads;
  files: readonly File[];
};

/**
 * [local] Rendered by ChatComposer under the attachment chips: one short line
 * saying why an upload failed and what to do. The failed chip itself carries
 * the retry.
 */
export default function AttachmentUploadNotice({ uploads, files }: AttachmentUploadNoticeProps) {
  const { t } = useTranslation('chat');
  const { first, count } = useUploadFailures(uploads, files);
  if (first?.status !== 'failed') {
    return null;
  }
  // The server's own reason (too large, say) wins over the generic one.
  const reason = first.detail?.replace(/[.。]\s*$/, '') ?? t(`input.attachmentUpload.failed.${first.reason}`);
  return (
    // The app's error-text colours: the stock dark `--destructive` is a fill
    // (2:1 as text), and BP Night maps these two to its own red.
    <p role="alert" data-slot="attachment-upload-notice" className="mt-2 px-1 text-xs text-red-600 dark:text-red-400">
      {count === 1
        ? t('input.attachmentUpload.noticeOne', { reason })
        : t('input.attachmentUpload.noticeMany', { count })}
    </p>
  );
}
