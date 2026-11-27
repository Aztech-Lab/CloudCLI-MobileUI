/**
 * [local] Where the reader is in the transcript: the first message still on screen and
 * how far it sits from the pane's top edge. Restoring a position by this
 * anchor, rather than by the raw scrollTop, survives anything that changes the
 * height of what lies above it — older messages prepended, every row
 * reflowing to a new width — in Safari too, which has no scroll anchoring.
 */
export type ScrollRestoreState = {
  height: number;
  top: number;
  anchor: HTMLElement | null;
  anchorOffset: number | null;
  /** The anchor's height when captured, to keep the reader's place inside a row that reflows. */
  anchorHeight: number;
};

export function captureScrollRestoreState(container: HTMLDivElement): ScrollRestoreState {
  const containerBounds = container.getBoundingClientRect();
  const anchor = Array.from(container.querySelectorAll<HTMLElement>('.chat-message'))
    .find((element) => element.getBoundingClientRect().bottom >= containerBounds.top)
    ?? null;
  const anchorBounds = anchor?.getBoundingClientRect();

  return {
    height: container.scrollHeight,
    top: container.scrollTop,
    anchor,
    anchorOffset: anchorBounds ? anchorBounds.top - containerBounds.top : null,
    anchorHeight: anchorBounds?.height ?? 0,
  };
}

/**
 * Scrolls `container` so the reader is back at the captured place; false when
 * the anchor is gone. A reader partway down a long message keeps the same
 * share of it above the pane's edge, so a row that reflowed to a new width
 * (shorter on a wider screen) still opens where they were reading.
 */
export function restoreAnchor(container: HTMLDivElement, state: ScrollRestoreState): boolean {
  if (!state.anchor?.isConnected || state.anchorOffset === null) {
    return false;
  }
  const anchorBounds = state.anchor.getBoundingClientRect();
  const readShare = state.anchorOffset < 0 && state.anchorHeight > 0 ? -state.anchorOffset / state.anchorHeight : 0;
  const wantedOffset = readShare > 0 ? -readShare * anchorBounds.height : state.anchorOffset;
  container.scrollTop += anchorBounds.top - container.getBoundingClientRect().top - wantedOffset;
  return true;
}
