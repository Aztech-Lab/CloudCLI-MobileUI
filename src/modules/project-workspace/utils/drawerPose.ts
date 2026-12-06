/**
 * [local] The mobile drawer's poses while a finger moves it (docs/fork/GESTURES.md). The
 * stylesheet owns every resting pose and the motion between them (index.css, keyed on the
 * overlay's data-state); these write inline styles only while a drag is in progress, and
 * hand the motion back to the stylesheet when it ends.
 */

/** The drawer's three layers: the full-screen overlay, its panel and its dim. */
export type DrawerLayers = {
  overlay: HTMLElement | null;
  panel: HTMLElement | null;
  backdrop: HTMLElement | null;
};

/**
 * The finger holds the drawer `offset` px from open (0 open, -width closed), with the dim at
 * `openness` (1 to 0). Transitions are off, so the drawer moves with the finger. A closed
 * overlay is hidden, and its stylesheet delays visibility changes, so it is shown inline at
 * once; touches are unaffected, since a touch stays with the element it landed on.
 */
export function writeDragPose({ overlay, panel, backdrop }: DrawerLayers, offset: number, openness: number) {
  if (overlay) {
    overlay.style.transition = 'none';
    overlay.style.visibility = 'visible';
  }
  if (panel) {
    panel.style.transition = 'none';
    panel.style.transform = `translateX(${offset}px)`;
  }
  if (backdrop) {
    backdrop.style.transition = 'none';
    backdrop.style.opacity = String(openness);
  }
}

/**
 * Letting go towards `open`: the resting pose is written inline at once, with the
 * stylesheet's transitions back on, so the slide starts this frame from where the finger
 * left the drawer instead of waiting for React's render. clearDrawerPose follows once the
 * matching render is in (an unchanged value, so nothing moves).
 */
export function writeSettlePose({ overlay, panel, backdrop }: DrawerLayers, open: boolean) {
  // Opening shows the overlay and takes touches at once (the app's state, and so
  // data-state, follows a frame later). Both properties are inherited, so writing them
  // restyles the whole sidebar, about 1000 elements: closing leaves them to the state's
  // render, after the slide's first frame, and never touches the overlay while it rests
  // open. The closing drawer still takes taps for that frame; each of them only closes it.
  if (overlay && open) {
    overlay.style.transition = '';
    overlay.style.visibility = 'visible';
    overlay.style.pointerEvents = 'auto';
  } else if (overlay && overlay.style.visibility) {
    // Closed again before an opening settle rendered: hidden once the slide has finished.
    overlay.style.transition = '';
    overlay.style.visibility = '';
    overlay.style.pointerEvents = '';
  }
  if (panel) {
    panel.style.transition = '';
    // Exactly the stylesheet's resting values, so handing the pose back changes nothing.
    panel.style.transform = open ? 'none' : 'translateX(-100%)';
  }
  if (backdrop) {
    backdrop.style.transition = '';
    backdrop.style.opacity = open ? '1' : '0';
  }
}

/** Hands every pose back to the stylesheet, which transitions to its resting pose. */
export function clearDrawerPose(layers: DrawerLayers) {
  for (const element of [layers.overlay, layers.panel, layers.backdrop]) {
    if (!element) continue;
    element.style.transition = '';
    element.style.transform = '';
    element.style.opacity = '';
    element.style.visibility = '';
    element.style.pointerEvents = '';
  }
}
