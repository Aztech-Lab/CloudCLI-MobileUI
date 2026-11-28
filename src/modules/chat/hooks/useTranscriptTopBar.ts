import { useEffect } from 'react';
import type { RefObject } from 'react';

/**
 * [local] The transcript's top bar (background-tasks strip and Export) is a sticky band
 * inside the scroll pane (docs/fork/TRANSCRIPT.md). It takes room in the transcript, so
 * this keeps two things in step with its height:
 *
 * - the pane's `scroll-padding-top` (`--transcript-top-inset`), so a message scrolled
 *   into view (a search jump, a strip chip's reveal) lands below the band, not under it;
 * - a pane pinned to the bottom stays there when the band grows or shrinks (a task
 *   starts, the strip opens, the keyboard hides Export). A reader elsewhere is left
 *   where the layout puts them: the band is in flow at the top, so what they read moves
 *   with it and stays below it, as the strip has always pushed the transcript down.
 */
export function useTranscriptTopBar(
  /** The band; null while the transcript is empty and has none. */
  bar: HTMLElement | null,
  paneRef: RefObject<HTMLElement | null>,
  isPinnedToBottom: () => boolean,
): void {
  useEffect(() => {
    const pane = paneRef.current;
    if (!bar || !pane) return undefined;

    let height = -1;
    const follow = () => {
      const next = bar.offsetHeight;
      if (next === height) return;
      const isFirstLayout = height === -1;
      height = next;
      pane.style.setProperty('--transcript-top-inset', `${next}px`);
      if (!isFirstLayout && isPinnedToBottom()) pane.scrollTop = pane.scrollHeight;
    };
    const observer = new ResizeObserver(follow);
    follow();
    observer.observe(bar);
    return () => {
      observer.disconnect();
      pane.style.removeProperty('--transcript-top-inset');
    };
  }, [bar, paneRef, isPinnedToBottom]);
}
