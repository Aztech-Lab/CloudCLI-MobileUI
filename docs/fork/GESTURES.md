# Touch gestures

Who owns a touch on the phone, and how the gestures stay out of each other's way. The user's
device is an iPhone foldable used as a home-screen app (466×678 outer screen, 890×626
unfolded), touch only.

## The gestures

| Gesture | Where | Decided | Code |
|---|---|---|---|
| Swipe between tabs | workspace content | at touchend, from the whole movement | `project-workspace/hooks/useWorkspaceSwipeNavigation.ts` |
| Drag the drawer out (first tab, or the home screen) | workspace content | once the finger leaves the tap slop | `project-workspace/utils/drawerDrag.ts`, `hooks/useWorkspaceSwipeNavigation.ts` |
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
- **A tap is a tap.** A finger that never strays more than `TAP_SLOP_PX` (10 px) from where it
  landed clicks, whatever a gesture made of its moves. The pull and the drawer claim a touch on
  its first move, however small, and a touch whose move had its default prevented sends no click
  (Touch Events spec), so a tap with a few pixels of jitter could be swallowed.
  `listenToSingleTouch` then prevents the touchend's default and clicks what the finger landed on
  itself (exactly one click, in every browser), unless the gesture's own release claimed the end.

## The drawer follows the finger

The drawer moves the same way whichever gesture drives it, through one handle
(`useDrawerHandle`, shared by `context/MobileDrawerContext.ts`): `follow(offset, openness)`
while the finger is down, `settle(open)` when it lets go. The drawer's region installs the
handle; the workspace's drag and the menu button use it.

**Slide first, then the state.** `settle` writes the target pose inline at once, with the
stylesheet's transition, and sets the app's `sidebarOpen` after that frame has painted
(`afterNextPaint`). Rendering the drawer's state, and the sidebar under it, before that frame
held the slide's start back by the render. Picking a session, a project or a new session in the
drawer works the same way (`ProjectSidebarRegion`): the drawer starts sliding out, and the pick
runs after the slide's first frame, so the session renders while the compositor slides. The
picks a row makes (its project, then its session) and the drawer's own state run in one task,
so React renders them as one; run as separate tasks they rendered the sidebar's closing on its
own first and put the session about 150 ms (4x CPU) later. Measured over 8 switches at 4x: the
slide starts at about 35 ms (before: 165 ms); the session is ready at about 600 ms against 450 ms
before, well inside the slide's 320 ms at full speed, so it is there when the drawer is gone. Measured
in the sandbox at 4x CPU throttling: the slide's first frame came 160 to 500 ms after the tap,
now 13 to 50 ms. Closing never writes the overlay's `visibility` or `pointer-events`: both are
inherited, and writing them restyled the whole sidebar (about 1000 elements, 80 to 130 ms at 4x)
before the first frame; the state's render does that after it. Opening writes both, so the
drawer takes taps the moment it starts to slide in. `settle` remembers where it sent the drawer
until the state has rendered there, so two settles within a frame (the menu button tapped twice,
a pick right after opening) end where the last one pointed, without a stop on the way.

**Drag it out.** On the first tab (or the home screen, which has no tabs) a drag to the right
pulls the drawer out with the finger. The workspace listens passively, so the drag is decided
once the finger leaves the tap slop, and only for a clearly sideways move (at least 1.5 times
wider than tall, to the right, with no horizontal scroller under the finger that could still
scroll that way); anything else stays a scroll or a tab swipe for the whole touch. While the
drawer follows, the vertical scrollers under the finger are held still (`overflow-y: hidden`,
`holdVerticalScrollers`), since a passive listener cannot prevent their scroll. Letting go past
30% of the width, or with a flick to the right (0.5 px/ms), opens it; anything else puts it back.
In a browser tab a touch starting within 24 px of a screen edge belongs to Safari's back
gesture; the home-screen app has none, so there the edge is where the drag naturally starts.

## Swipe to close the drawer

`ProjectSidebarRegion` renders the overlay with `data-state="open|closed"`. `src/index.css` owns
the motion: the panel's `transform` and the dim's `opacity` transition over `--drawer-duration`
with `--drawer-ease` (a theme sets these two; BP Night uses 0.32 s on the iOS sheet curve). On
close the overlay stops taking touches at once but stays visible until the slide has finished
(`transition: visibility 0s linear var(--drawer-duration)`), so closing animates as opening does.

While the finger drags, `useDrawerSwipeToClose` moves the panel and fades the dim through the
handle, directly (no React render per move), with transitions off. On release:

| Release | Effect |
|---|---|
| dragged at least 30% of the drawer's width, not flicked back | close: `settle(false)`, the slide runs from the finger's position and the state follows after its first frame |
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
