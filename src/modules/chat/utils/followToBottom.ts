/** Frames to keep following at most (~1s), and stable frames that end it early. */
const MAX_FRAMES = 60;
const STABLE_FRAMES = 3;

/**
 * Scrolls a pane to its end and keeps it there while what is below still
 * grows: rows that render only once on screen measure themselves, markdown
 * and code highlighting settle, images load. It re-scrolls every frame until
 * the height has not changed for a few frames, or about a second has passed,
 * or `stillWanted()` turns false (a new session), or the reader touches or
 * wheels the pane, which hands control straight back to them. (Not the scroll
 * position: rows growing below can briefly leave the pane "not at the end",
 * and that must not end the following.)
 *
 * The first write happens with the pane's own scrolling switched off for one
 * frame. That stops an iOS momentum scroll: WebKit keeps a fling running
 * through a plain scrollTop write and carries the pane back up, so a tap on
 * "scroll to bottom" mid-fling used to stop short.
 *
 * `onSettled` runs when following ends by itself (settled or timed out), not
 * when it is stopped. Returns a function that stops following.
 */
export function followToBottom(
  container: HTMLElement,
  stillWanted: () => boolean,
  onSettled: () => void = () => {},
): () => void {
  let frame = 0;
  let stable = 0;
  let lastHeight = -1;
  let rafId = 0;
  let readerTookOver = false;

  const takeOver = () => { readerTookOver = true; };
  const readerEvents = ['touchstart', 'wheel'] as const;
  readerEvents.forEach((name) => container.addEventListener(name, takeOver, { passive: true }));
  const release = () => {
    readerEvents.forEach((name) => container.removeEventListener(name, takeOver));
    container.style.overflowY = '';
  };

  container.style.overflowY = 'hidden';
  container.scrollTop = container.scrollHeight;

  const tick = () => {
    container.style.overflowY = '';
    if (readerTookOver || !stillWanted()) {
      release();
      return;
    }
    container.scrollTop = container.scrollHeight;
    stable = container.scrollHeight === lastHeight ? stable + 1 : 0;
    lastHeight = container.scrollHeight;
    frame += 1;
    if (stable < STABLE_FRAMES && frame < MAX_FRAMES) {
      rafId = requestAnimationFrame(tick);
    } else {
      release();
      onSettled();
    }
  };
  rafId = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(rafId);
    release();
  };
}
