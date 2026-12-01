import { acceptAuthResponseHeaders, api, authorizationHeaders, readApiErrorMessage } from '@/shared/api';
import { createUuidV4 } from '@/modules/chat/utils/uuid';
import type { AttachmentTransport, UploadOutcome } from '@/modules/chat/attachments/attachmentUploads';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * Reads a finished request: the server's response is untrusted input, so the
 * descriptor is accepted only in the shape the route returns for one file.
 */
const readResponse = (xhr: XMLHttpRequest): UploadOutcome => {
  const body = parseJson(xhr.responseText);
  if (xhr.status < 200 || xhr.status >= 300) {
    return {
      kind: 'rejected',
      reason: 'server',
      // A proxy's 502/504 or a server hiccup may pass on a fresh request; a
      // 4xx (too large, not signed in) will not.
      retryable: xhr.status >= 500,
      detail: readApiErrorMessage(body),
    };
  }
  const attachments = body && typeof body === 'object' && 'attachments' in body ? body.attachments : null;
  return Array.isArray(attachments) && attachments.length === 1
    ? { kind: 'uploaded', descriptor: attachments[0] }
    // A 200 cut short (or rewritten by a proxy) is worth one fresh try.
    : { kind: 'rejected', reason: 'server', retryable: true, detail: null };
};

/**
 * [local] Used by the composer's AttachmentUploads: sends one file to
 * POST /api/assets/files through XMLHttpRequest, the only browser API that
 * reports upload progress. Resolves with the outcome and never rejects.
 */
export const xhrAttachmentTransport: AttachmentTransport = ({ body, signal, onProgress }) => (
  new Promise<UploadOutcome>((resolve) => {
    const requestId = createUuidV4();
    const xhr = new XMLHttpRequest();
    const finish = (outcome: UploadOutcome) => {
      if (outcome.kind === 'rejected') {
        // Correlates with the server's log line. No filenames, data or raw errors.
        const echoed = xhr.getResponseHeader('X-Upload-Request-ID');
        console.warn({
          event: 'attachment_upload_failed',
          requestId: echoed && UUID_PATTERN.test(echoed) ? echoed : requestId,
          phase: outcome.reason,
          status: xhr.status || undefined,
        });
      }
      resolve(outcome);
    };

    xhr.open('POST', api.assets.filesUploadUrl());
    Object.entries({ ...authorizationHeaders(), 'X-Upload-Request-ID': requestId })
      .forEach(([name, value]) => xhr.setRequestHeader(name, value));
    xhr.upload.onprogress = (event) => onProgress(event.loaded, event.lengthComputable ? event.total : body.size);
    xhr.onload = () => {
      acceptAuthResponseHeaders(xhr.status, (name) => xhr.getResponseHeader(name));
      finish(readResponse(xhr));
    };
    xhr.onerror = () => finish({ kind: 'rejected', reason: 'network', retryable: true, detail: null });
    xhr.onabort = () => finish({ kind: 'aborted' });
    signal.addEventListener('abort', () => xhr.abort(), { once: true });

    const form = new FormData();
    form.append('files', body, body.name);
    xhr.send(form);
  })
);
