import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { ChatImage } from '@/shared/types';

/**
 * Resolves one chat image to a displayable src at full size. Inline data URLs
 * are used directly; path-based attachments are fetched as blobs (a bare
 * <img src> cannot carry the auth header) — first from the global assets route
 * (`~/.cloudcli/assets`), then from the project files route as a fallback for
 * sessions recorded before attachments moved to the global store. The blob is
 * let go when the caller unmounts.
 *
 * Used by the bubble's tiles for pictures you just attached, and by the
 * lightbox of a stored picture (StoredImage), which opens on its thumbnail
 * while this loads the full file.
 */
export function useChatImageSrc(image: ChatImage, projectId?: string | null): { src: string | null; failed: boolean } {
  // The fetched blob, tagged with the request it answers, so a result for an
  // earlier path or project is never shown for the current one.
  const requestKey = `${projectId ?? ''}\u0000${image.path ?? ''}`;
  const [loaded, setLoaded] = useState<{ key: string; src: string | null; failed: boolean } | null>(null);

  useEffect(() => {
    const imagePath = image.path;
    if (image.data || !imagePath) {
      return;
    }

    const filename = imagePath.split(/[\\/]/).pop() || '';
    let objectUrl: string | null = null;
    const controller = new AbortController();

    const candidateRequests: Array<() => Promise<Response>> = [
      () => api.assets.image(filename, { signal: controller.signal }),
      ...(projectId
        ? [() => api.readFileBlob(projectId, imagePath, { signal: controller.signal })]
        : []),
    ];

    const load = async () => {
      for (const requestCandidate of candidateRequests) {
        try {
          const response = await requestCandidate();
          if (!response.ok) {
            continue;
          }
          const blob = await response.blob();
          objectUrl = URL.createObjectURL(blob);
          setLoaded({ key: requestKey, src: objectUrl, failed: false });
          return;
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') {
            return;
          }
        }
      }
      setLoaded({ key: requestKey, src: null, failed: true });
    };

    void load();

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [image.data, image.path, projectId, requestKey]);

  if (image.data) {
    return { src: image.data, failed: false };
  }
  if (!image.path) {
    return { src: null, failed: true };
  }
  return loaded?.key === requestKey
    ? { src: loaded.src, failed: loaded.failed }
    : { src: null, failed: false };
}
