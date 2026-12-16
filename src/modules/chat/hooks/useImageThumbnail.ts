import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { ChatImage } from '@/shared/types';

/**
 * Thumbnails of the pictures in a transcript, yours and the tools', decoded
 * into object URLs once per page and shared (docs/fork/TOOL_IMAGES.md).
 *
 * Their bytes come through the browser cache (`fetchImmutable`): a picture's
 * name is its content's hash, so a reload costs no download. This layer sits
 * above that: a row scrolled away and back draws its picture in its very first
 * frame, with no fetch and no blob read at all, since one object URL serves
 * every row that shows the picture. The most recently used `capacity` are kept
 * (about 25 KB each); older ones are let go.
 */
export class ThumbnailUrls {
  /** Insertion order is recency: a hit moves to the end, eviction takes the front. */
  private readonly loads = new Map<string, Promise<string | null>>();

  /** URLs already made, so a row mounting again draws its picture in its first frame. */
  private readonly ready = new Map<string, string>();

  constructor(
    private readonly capacity: number,
    private readonly fetchBlob: (name: string) => Promise<Blob | null>,
  ) {}

  peek(name: string): string | undefined {
    return this.ready.get(name);
  }

  /** The object URL for a picture, or null when it could not be loaded (asked again next time). */
  get(name: string): Promise<string | null> {
    const known = this.loads.get(name);
    if (known) {
      this.loads.delete(name);
      this.loads.set(name, known);
      return known;
    }
    const load = this.fetchBlob(name).then((blob) => {
      const url = blob ? URL.createObjectURL(blob) : null;
      if (this.loads.get(name) === load) {
        if (url) this.ready.set(name, url);
        else this.loads.delete(name);
      }
      return url;
    });
    this.loads.set(name, load);
    for (const [oldest, oldLoad] of this.loads) {
      if (this.loads.size <= this.capacity) break;
      this.loads.delete(oldest);
      this.ready.delete(oldest);
      // An <img> that already shows it keeps its decoded picture.
      void oldLoad.then((url) => url && URL.revokeObjectURL(url));
    }
    return load;
  }
}

const fetchThumbnail = async (name: string): Promise<Blob | null> => {
  try {
    const response = await api.assets.thumbnail(name);
    return response.ok ? await response.blob() : null;
  } catch {
    // A dropped connection reads as a picture that did not load; the next mount asks again.
    return null;
  }
};

export const thumbnailUrls = new ThumbnailUrls(200, fetchThumbnail);

/** `undefined` while loading, `null` when it could not be loaded. */
type Loaded = { name: string; src: string | null | undefined };

/**
 * True for a picture stored from a transcript: its path is a bare name in the assets folder, so it
 * has a thumbnail. One you just attached has an absolute path and loads as it always did.
 */
export const isStoredImage = (image: ChatImage): image is ChatImage & { path: string } =>
  typeof image.path === 'string' && image.path.length > 0 && !/[\\/]/.test(image.path);

/** The thumbnail's object URL for a stored picture name, and whether it could not be loaded. */
export function useImageThumbnail(name: string): { src: string | null; failed: boolean } {
  const [loaded, setLoaded] = useState<Loaded>(() => ({ name, src: thumbnailUrls.peek(name) }));

  useEffect(() => {
    let live = true;
    // Also on a hit: it marks the picture recently used.
    void thumbnailUrls.get(name).then((src) => {
      if (live) setLoaded((prev) => (prev.name === name && prev.src === src ? prev : { name, src }));
    });
    return () => {
      live = false;
    };
  }, [name]);

  const src = loaded.name === name ? loaded.src : thumbnailUrls.peek(name);
  return { src: src ?? null, failed: src === null };
}
