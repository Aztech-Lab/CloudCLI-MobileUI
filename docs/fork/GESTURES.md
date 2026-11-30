# Touch gestures

Who owns a touch on the phone, and how the gestures stay out of each other's way. The user's
device is an iPhone foldable used as a home-screen app (466×678 outer screen, 890×626
unfolded), touch only.

## The gestures

| Gesture | Where | Decided | Code |
|---|---|---|---|
| Swipe between tabs; swipe back from the first tab opens the drawer | workspace content | at touchend, from the whole movement | `project-workspace/hooks/useWorkspaceSwipeNavigation.ts` |
| Swipe the drawer closed | the open drawer and its dim | on the first move | `project-workspace/utils/drawerDrag.ts`, `hooks/useDrawerSwipeToClose.ts` |
| Pull to refresh | the sidebar's list, at its top | on the first move | `sidebar/utils/pullToRefresh.ts`, `hooks/usePullToRefresh.ts` |
| Long press for a tooltip | controls with a `Tooltip` | after 500 ms held still | `shared/ui/Tooltip.tsx` |

## Rules they share

- **One finger, one listener.** Every gesture reads touches through `listenToSingleTouch`
  (`src/shared/touchGesture.ts`): it samples the finger (`TouchSample`: client px and
  `performance.now()`), reports `start`, `move` and `end`, and ends the touch through `cancel`
  when a second finger lands or the system takes the touch, ignoring the rest of it until every
  finger has lifted. Its move and end listeners are passive unless the gesture claims the touch
  (`claimsTouch`: the drawer and the pull, which prevent scrolling under a drag).
- **Snapshot at touchstart.** What lies under the finger is read once, when it lands
  (`utils/touchTarget.ts`, `inspectTouchTarget`): fields, editable content, `[data-no-swipe-nav]`
  (code, tables, diffs) and fixed overlays keep the touch; horizontal scrollers are recorded with
  whether they could still scroll each way. By the time a gesture is decided, a drag may already
  have scrolled them to their end, so the decision reads the snapshot, not the live state.
- **The axis is decided on the first move**, and kept for the whole touch, by one rule:
  `dominantDirection` names the larger component of the move, vertical winning a tie. The pull
  claims `'down'` (`dy >= |dx|`), the drawer `'left'` (`-dx > |dy|`). A move has exactly one
  direction, so the claims are disjoint by construction (`src/shared/tests/touchGesture.dom.test.ts`
  checks every first move in a 25×25 px square), and a touch in the drawer's list is a scroll, a
  pull or a drag, never two of them.
- **Layers do not share touches.** The drawer is a fixed overlay, so the tab swipe never sees
  touches on it (`inspectTouchTarget` treats fixed ancestors as keepers), and while it is open it
  covers the workspace. The quick-settings handle sits under every modal layer (z-40), so a tap
  on a dim always reaches the dim.
- **One owner per motion.** A gesture writes `transform`/`opacity` inline only while the finger
  is down; the resting poses and the motion between them belong to one stylesheet transition.

## Swipe to close the drawer

`ProjectSidebarRegion` renders the overlay with `data-state="open|closed"`. `src/index.css` owns
the motion: the panel's `transform` and the dim's `opacity` transition over `--drawer-duration`
with `--drawer-ease` (a theme sets these two; BP Night uses 0.32 s on the iOS sheet curve). On
close the overlay stops taking touches at once but stays visible until the slide has finished
(`transition: visibility 0s linear var(--drawer-duration)`), so closing animates as opening does.

While the finger drags, `useDrawerSwipeToClose` writes the panel's `translateX` and the dim's
opacity directly (no React render per move) with transitions off. On release:

| Release | Effect |
|---|---|
| dragged at least 30% of the drawer's width, not flicked back | close: the closed pose is written inline at once and the stylesheet transition runs from the finger's position; the inline pose is cleared once the closed render is in |
| a leftward flick, at least 0.5 px/ms over the last 80 ms | close, from any distance |
| anything else | spring back: the inline pose is cleared and the transition returns the drawer to open |
| a tap (lifted within 10 px of where it landed) on the dim | close; the touch's default is prevented so iOS's follow-up click cannot land under the overlay |

A touch on a field or code block, or a horizontal scroller that can still scroll left, keeps the
touch out of the gesture. A second finger or `touchcancel` ends it: the drawer stays open and
returns to its resting pose. Under
`prefers-reduced-motion` the drawer still follows the finger (direct manipulation), and every
release is instant.

## Tooltips on touch

`Tooltip` opens on `pointerenter` from a mouse or pen only. A touch fires `pointerenter` as the
finger lands and iOS sends compatibility mouse events after the tap; neither opens one any more.
A long press (500 ms without moving) shows it, for icon-only controls whose tooltip is the only
caption; it hides 1.5 s after the finger lifts, or on the next tap anywhere.
