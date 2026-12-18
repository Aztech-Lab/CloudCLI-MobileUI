import { randomUUID } from 'node:crypto';

import type { RequestHandler } from 'express';
import multer from 'multer';

type UploadOptions = {
  kind: 'images' | 'files';
  maxBytes: number;
  maxFiles: number;
  /** Overridable for tests; see `UPLOAD_IDLE_TIMEOUT_MS`. */
  idleTimeoutMs?: number;
};

/**
 * [local] How long an upload may receive no bytes before the server gives up
 * on it. Node only emits the request's timeout while its body is still
 * arriving, and any byte restarts it, so a slow upload that keeps sending is
 * never cut. Three times the client's 20 s stall window, so the client always
 * gives up first and retries on a fresh connection; this only frees the socket
 * and the partial file, which Node's own `requestTimeout` held for 300 s.
 * docs/fork/ATTACHMENT_UPLOADS.md
 */
export const UPLOAD_IDLE_TIMEOUT_MS = 60_000;

/** The request was cut by the idle timeout above. */
class UploadStalledError extends Error {
  constructor() {
    super('The upload stopped sending data.');
  }
}

const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INVALID_IMAGE_TYPE = 'Invalid file type. Only JPEG, PNG, GIF, WebP, and SVG are allowed.';
const STORAGE_ERROR_CODES = new Set(['ENOSPC', 'EDQUOT', 'EACCES', 'EROFS', 'EPERM']);

type UploadFailure = { status: number; code: string; message: string };

const multerFailure = ({ code }: multer.MulterError, options: UploadOptions): UploadFailure => {
  if (code === 'LIMIT_FILE_SIZE') {
    return { status: 413, code, message: `Each file must be ${options.maxBytes / (1024 * 1024)} MB or smaller.` };
  }
  const tooMany = code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE';
  return {
    status: 400,
    code,
    message: tooMany
      ? `Upload at most ${options.maxFiles} files using the attachment picker.`
      : 'The upload request could not be read. Please select the files again.',
  };
};

/** The status, code and user-facing message for an upload error; raw error text never reaches the client. */
function classifyUploadError(error: unknown, options: UploadOptions): UploadFailure {
  if (error instanceof UploadStalledError) {
    return { status: 408, code: 'UPLOAD_STALLED', message: 'The upload stopped sending data. Please try again.' };
  }
  if (error instanceof multer.MulterError) return multerFailure(error, options);
  if (error instanceof Error && /Unexpected end of|Boundary not found|Multipart:/i.test(error.message)) {
    return { status: 400, code: 'UPLOAD_INCOMPLETE', message: 'The upload was interrupted. Please try again.' };
  }
  if (options.kind === 'images' && error instanceof Error && error.message === INVALID_IMAGE_TYPE) {
    return { status: 400, code: 'UPLOAD_INVALID_TYPE', message: INVALID_IMAGE_TYPE };
  }
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (typeof code === 'string' && STORAGE_ERROR_CODES.has(code)) {
    return { status: 503, code: 'UPLOAD_STORAGE_UNAVAILABLE', message: 'File storage is temporarily unavailable. Please try again later.' };
  }
  return { status: 500, code: 'UPLOAD_FAILED', message: 'Upload failed. Please try again.' };
}

/** Used by the assets routes to correlate uploads and report safe, actionable failures. */
export function createAssetUploadMiddleware(
  upload: RequestHandler,
  options: UploadOptions,
  logger: Pick<Console, 'info' | 'warn'> = console,
): RequestHandler {
  return (request, response, next) => {
    // Accept only UUIDs: arbitrary header values must never enter diagnostic logs.
    const suppliedId = request.headers['x-upload-request-id'];
    const requestId = typeof suppliedId === 'string' && REQUEST_ID_PATTERN.test(suppliedId)
      ? suppliedId : randomUUID();
    response.setHeader('X-Upload-Request-ID', requestId);
    const started = Date.now();
    let terminalLogged = false;
    const logTerminal = (event: string) => {
      if (terminalLogged) return;
      terminalLogged = true;
      // Deliberately omit names, paths, bodies, headers, query strings and raw errors.
      logger.info({
        event, requestId, kind: options.kind, durationMs: Date.now() - started,
        status: response.writableFinished ? response.statusCode : undefined,
        requestComplete: request.complete,
      });
    };
    response.once('finish', () => logTerminal('attachment_upload_finished'));
    request.once('aborted', () => logTerminal('attachment_upload_aborted'));
    response.once('close', () => {
      if (!response.writableFinished) logTerminal('attachment_upload_disconnected');
    });
    request.setTimeout(options.idleTimeoutMs ?? UPLOAD_IDLE_TIMEOUT_MS, () => {
      logTerminal('attachment_upload_stalled');
      // multer sees the error, removes the partial file and calls back below.
      request.destroy(new UploadStalledError());
    });

    upload(request, response, (error?: unknown) => {
      if (!error) return next();

      const { status, code, message } = classifyUploadError(error, options);
      logger.warn({ event: 'attachment_upload_failed', requestId, kind: options.kind, code, status });
      // A disconnected client cannot receive JSON; do not write to its closed socket.
      if (response.destroyed || response.headersSent) return;
      response.status(status).json({ error: message, code, requestId });
    });
  };
}
