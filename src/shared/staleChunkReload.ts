/**
 * [local] Reloads the page once when a chunk of the build it was loaded from has gone.
 *
 * Asset names carry a content hash, and a deploy replaces the whole set. A page opened before
 * the deploy still asks for the old names when it first needs a lazy panel, a language or the
 * export, and the server answers 404; without this the failed import trips the error boundary.
 * Every dynamic import in the build goes through Vite's preload helper, which dispatches
 * `vite:preloadError` on the window when the chunk, or a stylesheet or chunk it needs, fails to
 * load. Calling `preventDefault` stops the helper from throwing (the import then resolves to
 * undefined, see `lazyComponent`), and the reload fetches the new index.html with the new names.
 *
 * A reload that does not cure it (the server is down, or the chunk is really missing) must not
 * become a loop: the attempt is stamped in sessionStorage, which lives as long as the tab and
 * survives the reload, and within `RETRY_WINDOW_MS` of it the error is let through to the
 * boundary as before. See docs/fork/LAUNCH.md.
 */

const ATTEMPT_KEY = 'stale-chunk-reload-at';
const RETRY_WINDOW_MS = 10_000;

export type StaleChunkReloadEnv = {
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  now: () => number;
  reload: () => void;
};

// sessionStorage is opened only on a failure: the first touch of it is a synchronous round trip
// to the browser's storage, which the launch has no reason to pay for.
const browserEnv = (): StaleChunkReloadEnv => ({
  target: window,
  storage: {
    getItem: (key) => window.sessionStorage.getItem(key),
    setItem: (key, value) => window.sessionStorage.setItem(key, value),
  },
  now: Date.now,
  reload: () => window.location.reload(),
});

/** Starts listening; returns the function that stops it. Registered once, in main.tsx. */
export function reloadOnStaleChunk({ target, storage, now, reload }: StaleChunkReloadEnv = browserEnv()): () => void {
  const onPreloadError = (event: Event) => {
    const lastAttempt = Number(storage.getItem(ATTEMPT_KEY) ?? 0);
    if (now() - lastAttempt < RETRY_WINDOW_MS) return;
    storage.setItem(ATTEMPT_KEY, String(now()));
    event.preventDefault();
    reload();
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
}
