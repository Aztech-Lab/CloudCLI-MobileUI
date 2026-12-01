import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream';

import type { Request } from 'express';
import type { StorageEngine } from 'multer';

type DiskNaming = {
  destination: () => Promise<string>;
  filename: (request: Request, file: Express.Multer.File) => string;
};

/**
 * [local] multer's disk storage, safe for uploads that end early. Used by the
 * assets routes.
 *
 * `multer.diskStorage` pipes the file into a write stream and waits for that
 * stream to finish. When the request ends mid-file (the client went away, or
 * the idle timeout cut it), nothing ends either stream: multer never calls
 * back, the file descriptor stays open and the partial file stays in the
 * assets folder. Here an unfinished request destroys the file stream; the
 * pipeline then closes the write stream, the partial file is removed, and
 * multer reports the request's error.
 */
export function abortableDiskStorage({ destination, filename }: DiskNaming): StorageEngine {
  return {
    _handleFile(request, file, callback) {
      const abandon = () => {
        if (!request.complete) {
          file.stream.destroy(new Error('The request ended before the file did.'));
        }
      };
      request.once('close', abandon);
      destination().then((directory) => {
        const storedName = filename(request, file);
        const storedPath = path.join(directory, storedName);
        const output = createWriteStream(storedPath);
        pipeline(file.stream, output, (error) => {
          request.off('close', abandon);
          if (error) {
            // The upload's own error is the one to report; the removal only tidies up.
            void rm(storedPath, { force: true }).then(() => callback(error), () => callback(error));
            return;
          }
          callback(null, { destination: directory, filename: storedName, path: storedPath, size: output.bytesWritten });
        });
      }, (error: unknown) => {
        request.off('close', abandon);
        callback(error);
      });
    },
    _removeFile(_request, file, callback) {
      rm(file.path, { force: true }).then(() => callback(null), callback);
    },
  };
}
