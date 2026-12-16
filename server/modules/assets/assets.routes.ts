import path from 'node:path';

import express from 'express';
import multer from 'multer';

import { abortableDiskStorage } from '@/modules/assets/abortable-disk-storage.js';
import { createAssetUploadMiddleware } from '@/modules/assets/upload.middleware.js';
import {
  buildStoredAttachmentRecords,
  buildStoredImageRecords,
  ensureImageAssetsDir,
  isAllowedImageMimeType,
  openStoredAttachmentAsset,
  resolveImageAssetFile,
} from '@/modules/assets/services/image-assets.service.js';
import { canThumbnail, imageThumbnails } from '@/shared/image-thumbnails.js';
import { asyncHandler } from '@/shared/utils.js';

const router = express.Router();
const IMAGE_UPLOAD_LIMITS = { fileSize: 5 * 1024 * 1024, files: 5 };
const FILE_UPLOAD_LIMITS = { fileSize: 10 * 1024 * 1024, files: 10 };

// Multer writes uploads straight into the global assets folder; the service
// owns the folder location and the response record shape. [local] The storage
// removes the partial file of an upload that ends early.
const storage = abortableDiskStorage({
  destination: ensureImageAssetsDir,
  filename: (req, file) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_');
    return `${uniqueSuffix}-${sanitizedName}`;
  },
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (isAllowedImageMimeType(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only JPEG, PNG, GIF, WebP, and SVG are allowed.'));
    }
  },
  limits: IMAGE_UPLOAD_LIMITS,
});

const attachmentUpload = multer({
  storage,
  limits: FILE_UPLOAD_LIMITS,
});

/**
 * Stores chat image attachments in the global `~/.cloudcli/assets` folder and
 * returns their absolute paths for use in provider prompts and chat history.
 */
router.post('/images', createAssetUploadMiddleware(upload.array('images', IMAGE_UPLOAD_LIMITS.files), {
  kind: 'images', maxBytes: IMAGE_UPLOAD_LIMITS.fileSize, maxFiles: IMAGE_UPLOAD_LIMITS.files,
}), (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  if (files.length === 0) {
    return res.status(400).json({ error: 'No image files provided' });
  }

  res.json({ images: buildStoredImageRecords(files) });
});

/**
 * Stores provider-neutral chat attachments. Files of any MIME type are
 * accepted because providers inspect them as data through their file-reading
 * tools; uploads are capped at 10 files and 10MB per file.
 */
router.post('/files', createAssetUploadMiddleware(attachmentUpload.array('files', FILE_UPLOAD_LIMITS.files), {
  kind: 'files', maxBytes: FILE_UPLOAD_LIMITS.fileSize, maxFiles: FILE_UPLOAD_LIMITS.files,
}), (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  if (files.length === 0) {
    return res.status(400).json({ error: 'No files provided' });
  }

  res.json({ attachments: buildStoredAttachmentRecords(files) });
});

/**
 * A transcript picture's name is its content's hash (shared/transcript-images.ts),
 * so the file under that name never changes and the browser may keep it for
 * good: a reload draws it with no request. The client fetches these through
 * `fetchImmutable`, which reads no auth headers from the response, so a cached
 * one can never replay a stale token. Anything else, and every error, is not
 * kept.
 */
const CONTENT_ADDRESSED = /^img-[0-9a-f]{40}\.[a-z]+$/;
const setCaching = (res: express.Response, filename: string, found: boolean) => {
  res.setHeader('Cache-Control', found && CONTENT_ADDRESSED.test(filename) ? 'private, max-age=31536000, immutable' : 'no-store');
};

/**
 * Serves one stored image asset by filename. Only files directly inside the
 * global assets folder are reachable; traversal attempts resolve to null.
 */
router.get('/images/:filename', async (req, res) => {
  const asset = await openStoredAttachmentAsset(req.params.filename);
  setCaching(res, req.params.filename, asset.status === 'found');
  if (asset.status === 'invalid') {
    return res.status(400).json({ error: 'Invalid asset filename' });
  }
  if (asset.status === 'missing') {
    return res.status(404).json({ error: 'Asset not found' });
  }

  res.setHeader('Content-Type', asset.contentType);
  // Stored-XSS hardening: never let the browser sniff a different type, and
  // force SVGs (which can carry scripts when rendered as a document) to
  // download instead of rendering inline. The chat UI is unaffected — it
  // fetches assets as blobs and shows them through <img>, where SVG scripts
  // never execute.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (asset.contentType === 'image/svg+xml') {
    res.setHeader('Content-Disposition', 'attachment');
  }
  asset.stream.pipe(res);
  asset.stream.on('error', (error) => {
    console.error('Error streaming image asset:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Error reading asset' });
    }
  });
});

const THUMBNAIL_ERRORS = {
  missing: [404, 'Asset not found'],
  unreadable: [415, 'Asset is not a readable image'],
} as const;

/**
 * Serves a small WebP copy of one stored raster image (shared/image-thumbnails.ts):
 * usually made already, when the picture was stored; otherwise made now, ahead
 * of queued work. The transcript draws these; the full file is fetched only
 * when a picture is opened. A disk error while making one is a 500.
 */
router.get('/thumbnails/:filename', asyncHandler(async (req, res) => {
  // One path segment; asyncHandler's untyped request widens it to string | string[].
  const filename = String(req.params.filename);
  const source = resolveImageAssetFile(filename);
  if (!source || !canThumbnail(filename)) {
    setCaching(res, filename, false);
    return res.status(400).json({ error: 'Invalid asset filename' });
  }
  const name = path.basename(source);
  const state = await imageThumbnails().ensure(name, source, true);
  setCaching(res, filename, state === 'ready');
  if (state !== 'ready') {
    const [status, error] = THUMBNAIL_ERRORS[state];
    return res.status(status).json({ error });
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // The assets folder sits under ~/.cloudcli, which send() would refuse as a dot-folder.
  res.type('image/webp').sendFile(imageThumbnails().fileFor(name), { dotfiles: 'allow' });
}));

/**
 * Downloads one stored non-image attachment. Content-Disposition prevents
 * uploaded HTML or other active formats from rendering in the application.
 */
router.get('/files/:filename', async (req, res) => {
  const asset = await openStoredAttachmentAsset(req.params.filename);
  if (asset.status === 'invalid') {
    return res.status(400).json({ error: 'Invalid asset filename' });
  }
  if (asset.status === 'missing') {
    return res.status(404).json({ error: 'Asset not found' });
  }

  res.setHeader('Content-Type', asset.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.filename.replace(/["\r\n]/g, '_')}"`);
  asset.stream.pipe(res);
  asset.stream.on('error', (error) => {
    console.error('Error streaming attachment asset:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Error reading asset' });
    }
  });
});

export default router;
