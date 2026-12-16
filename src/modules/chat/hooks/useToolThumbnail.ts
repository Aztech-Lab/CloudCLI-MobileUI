import { useEffect, useState } from 'react';

import { api } from '@/shared/api';

/**
 * Thumbnails of the pictures tools returned, loaded once per page and shared
 * (docs/fork/TOOL_IMAGES.md).
 *
 * Every API request is `cache: 'no-store'` (shared/api.ts), so the browser
 * cache cannot keep a picture between a row unmounting and mounting again; a
 * scroll back through a session would download every picture once more. A
 * tool picture's name is its content's hash, so its bytes never change and one
 * object URL can serve every row that shows it. The most recently used
 * `capacity` are kept (about 25 KB each); older ones are let go.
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

/** The thumbnail's object URL for a stored picture name, and whether it could not be loaded. */
export function useToolThumbnail(name: string): { src: string | null; failed: boolean } {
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
