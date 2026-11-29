import { useSyncExternalStore } from 'react';

/** Below Tailwind's `sm`: a phone's composer, whose toolbar row has room only for short labels. */
const NARROW_QUERY = '(max-width: 639px)';

let query: MediaQueryList | null = null;
const readQuery = (): MediaQueryList => (query ??= window.matchMedia(NARROW_QUERY));

function subscribe(onChange: () => void): () => void {
  const media = readQuery();
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

const getSnapshot = (): boolean => readQuery().matches;

/**
 * True while the composer is phone-narrow. The mode pill then reads its short
 * name, so the whole toolbar row (plan usage included) fits on a 466px screen
 * without the model and mode names running into an ellipsis. One shared
 * `MediaQueryList`; callers re-render only when the breakpoint is crossed.
 */
export function useNarrowComposer(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot);
}
