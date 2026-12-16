# Transcript: reading position, cards and thinking rows

How the chat transcript keeps the reader's place, and what its cards remember. Safari (every iPhone) has no CSS scroll anchoring, so nothing below may rely on the browser absorbing a height change above the reader.

## Rows: real height first, placeholder second

`transcript/TranscriptRow.tsx` is one row: a `LazyMessageRow` holding one item of the transcript, drawn by `TranscriptItemView`. It is memoized, and every prop is the row's own data or a pane-wide value that keeps its identity, so a stream tick re-renders only the rows it changed.

The items come from `utils/transcriptTurns.ts`, `projectTranscript`, a pure projection of the visible messages (LAYOUT.md, "Transcript grammar"):

| Item | What | Drawn by | Row key |
|---|---|---|---|
| `message` | a message that stands alone: your message, prose, an agent, a workflow, a plan, a question, an error | `MessageComponent` | the message's key |
| `activity` | a run of tool calls, thinking and checklist updates between two prose segments; while the run is the live end of the turn, the call in progress (`current`) | `transcript/ActivityBlock.tsx` | `activity-` + its first row's key |
| `turn-end` | after a finished turn's last row: its time, model, prose (to copy or hear) and the files it changed | `transcript/TurnEnd.tsx` | `turn-end-` + the key of the row it follows |

A turn starts at each message of yours that is not a side question; the last turn gets its end only once nothing runs, and a turn with nothing to show but its time (errors alone) gets none. The projection keeps identity: an item is cached (`WeakMap`) on its first row (an activity) or the row it follows (a turn end) and reused while its rows are the same objects, so a stream tick that changes one row rebuilds only the item that holds it, and every other `TranscriptRow` skips its render. The export document draws the same items, every activity open.

`transcript/LazyMessageRow.tsx` wraps every row. A row is first laid out with its real content, and only then may the lazy-row observer swap it for a placeholder of exactly the height it measured. Row boxes are `flow-root`, so that height includes the content's margins. There is no estimate anywhere: every row is measured before it can become a placeholder.

- No `content-visibility` / `contain-intrinsic-size` estimates on `.chat-message`: an estimate that settles to the real height later is a jump in Safari.

## The render window

The store can hold more of a session than the pane renders. `useChatSessionState` keeps `hiddenOlderCount`: how many of the oldest loaded messages are not rendered yet. The pane renders `chatMessages.slice(hiddenOlderCount)`. Counting from the front, not the tail, matters: a new message appended at the end changes nothing above the reader, where a "last N" window would drop a row off its top (a jump in Safari).

Rows come into the window in chunks (`REVEAL_CHUNK`, one history page), always above the reader and always with the scroll anchor kept (`pendingScrollRestoreRef`). Each chunk is a style and layout pass over the new rows: measured in the sandbox, about 250 ms of style recalculation at 4x CPU for 20 rows, spread evenly over the app's ~2,500 CSS rules (no single selector stands out). That cost cannot be made small, so it is made to land where it is not felt. A chunk goes in only:

- **when the reader rests:** no scroll event for `REVEAL_IDLE_MS` (160 ms) and no finger on the screen, within `REVEAL_AHEAD_SCREENS` (8) of the top. A momentum fling fires scroll events until it ends, so a resting pane has no momentum for the anchor's `scrollTop` write to stop (Safari stops a fling on any such write). Each chunk's own scroll event re-arms the check, so a rest fills the buffer chunk by chunk until eight screens of rows sit above the reader: enough that the next fling does not run into the top. Two screens were not (measured below);
- **or at the top** (`scrollTop < 100`), as before: there the fling has already ended against the edge.

`revealOlder` takes the chunk from memory while `hiddenOlderCount > 0`, and only then asks the server for the next page (`loadOlderMessages`). A page read ahead (`prefetchOlder`, below) counts as in hand only once it has arrived (`isOlderPageReady`); the resting trigger does not wait on a request in flight, because a fling could start while it is out and the rows would then land mid-fling. When a read-ahead arrives the resting check runs again, so a reader who stopped two screens from the top gets the page without moving.

**Load all** reads the whole transcript into the store (one request, as before) and keeps the window where it was: `hiddenOlderCount` becomes the number of messages that arrived above the oldest rendered one. Scrolling up then reveals chunk after chunk from memory, with no request and no wait. It used to render every row at once: on a 1,500-turn session that was 7,500 rows and 16,000 elements in one commit, a 2.2 s freeze at 4x CPU, two full style passes and a tab that kept all of it. The DOM now grows only as far as the reader actually goes. A search hit far back widens the window to the hit, as before.

Measured in the sandbox at 4x CPU, reading a 1,800-row session upward in eight rounds of a 2 s continuous scroll (a scroll event every frame) and a 1.5 s rest:

| | before | after |
| --- | --- | --- |
| Longest frame while scrolling | 261 ms | 90 ms |
| 99th percentile frame | 100 ms | 57 ms |
| Frames over 50 ms | 21 | 13 |
| Rounds that ran into the top | 7 of 8 | 0 of 8 |

"Load all" on a 1,500-turn session (9,000 messages): longest task 2,198 ms before, 335 ms after (most of it parsing the 20 MB answer); main thread busy 4.6 s before, 1.4 s after; rows in the DOM 7,516 before, 84 after. The frames over 50 ms that remain while scrolling (about 2% at 4x; 3 of 970 at 1x, where the 99th percentile is 28 ms) have no single cause: they are spread over paint, compositing, garbage collection and the scroll handler, and a shown row is light (about 30 elements). Keeping rows' content mounted out of view (`content-visibility: hidden` instead of unmounting) was measured and rejected: it saved the React work of remounting but cost as much again in style, paint and a second observer, with the same frame times.

## Switching sessions

- **Opened at the end, from the first frame.** The initial follow to the bottom (`utils/followToBottom.ts`) starts in a layout effect, as soon as the session's rows are committed, so their first paint is already at the end. It used to start in a passive effect after the loading flag cleared: the rows painted at the top and jumped to the end a few hundred milliseconds later.
- **A session opened earlier in this page shows at once.** Its slot is still in the store; the pane renders its newest chunk (the rest is revealed from memory on the way up) and one latest-page read (`requestLatestMessages`, a bounded merge) brings it up to date. The window is set in the very render that switches sessions (`windowSessionId`), not in an effect, which would first commit the new session under the old window. It used to be read again from scratch, and the fresh first page replaced what was on screen half a second later. Measured at 4x CPU: the switched-to session's first frame came 452 ms after the tap before, 193 ms after, already at the end.
- **A soft cross-fade.** When the pane changes from one session to another, the rows container fades in over 220 ms on the iOS curve (`cubic-bezier(0.32, 0.72, 0, 1)`). Opacity only: a transform would change the pane's scrollable area under the follower. Not on a new chat getting its id mid-run (that is the same conversation), and not with `prefers-reduced-motion`.
- **No spinner flash.** The "loading messages" spinner fades in only after 300 ms of waiting; a first page that is faster than that never shows one.

## Scroll anchor

`utils/scrollAnchor.ts` holds the reader's place as the first `.chat-message` still on screen and its offset from the pane's top (`captureScrollRestoreState`). `restoreAnchor` puts it back; for a reader partway through a long message it keeps the same share of that message above the edge, so a row that reflows shorter still opens where they were.

Two users:

- **Older messages load** (`hooks/useChatSessionState.ts`): the anchor is taken when the rows are inserted, not when the request goes out, so scrolling during the fetch (a fling's momentum) is kept.
  The next older page is *read* ahead: within ten screens of the top (`OLDER_PAGE_PREFETCH_SCREENS`) the scroll handler calls `sessionStore.prefetchOlder`, and the `fetchMore` that inserts it takes that read instead of making it (one per offset, used once; a failed read is simply made again). When the rows go in is the render window's business (below). A prefetched page passes the same "did the history shift" check as a page read on the spot.
- **Width changes** (`hooks/useReadingPositionOnResize.ts`): fold/unfold, rotation, sidebar. The anchor is taken whenever scrolling settles and restored in the ResizeObserver callback, before paint. A pane pinned to the bottom stays pinned, through height changes too: the keyboard shrinks the pane from below, and without this the newest messages went under it. For a reader elsewhere a height-only change needs nothing.

### Hidden tab rule

The workspace tabs hide the chat with `display: none`, which reports zero width and zero rects. Zero width is neither a resize nor a position worth taking: the observer and the capture both skip it. The tracked width and anchor live in a ref that outlives the effect, so a fold made while the reader was on another tab is put right when the chat shows again. `useLazyRowObserver` applies the same zero-size rule to row visibility.

### Following the end: `utils/followToBottom.ts`

Opening a session and the ↓ button both use one follower. It scrolls to the end and keeps re-scrolling every frame while the content below still grows (rows measuring as they render, markdown and images settling), until the height is stable for 3 frames or ~1s passes. The first write happens with the pane's scrolling switched off for one frame, which stops an iOS momentum fling that would otherwise carry the pane back up through a plain scrollTop write. A touch or wheel on the pane hands control back to the reader at once. The scroll position is not used for that, because rows growing below briefly leave the pane short of the end.

## Layers over the transcript

Nothing floats over message text. Each layer takes room of its own:

| Layer | Room | Code |
|---|---|---|
| Top bar: the background-tasks strip, the context meter and Export | a sticky row (`[data-slot="transcript-top-bar"]`) leading the pane, with no band behind it: the controls float, each on its own surface (the strip's card; a frosted chip for the meter and Export in the night family), and the row's empty space lets taps through to the text scrolling under it. Its height is the pane's `scroll-padding-top` (`--transcript-top-inset`), so a message scrolled into view lands below it. With the keyboard up (`html[data-keyboard-open]`, set by `useVisualViewportKeyboardOffset`) it drops Export, and goes away entirely unless background work runs. | `transcript/ChatMessagesPane.tsx`, `hooks/useTranscriptTopBar.ts`, `src/index.css` |
| Activity tab | the pane pads its bottom by the tab's height while it shows | `ChatMessagesPane` |
| Scroll-to-bottom arrow | a round button floating over the pane's bottom edge, with no band behind it; it sits just above the dock (the run tray is in the composer's flow, so nothing covers it). Only its place is a layer concern: the tap runs the follower above | `ChatInterface` (`[data-slot="scroll-to-bottom"]`) |

The band is in flow at the top of the pane, so when it grows (a task starts, the strip opens) the text below it moves down with it, as the strip always pushed the transcript down: nothing slides under it. A reader pinned to the bottom stays at the bottom through every one of these changes (the bar's height, the activity tab's padding, the keyboard).

## Send flight

A message sent from this tab is thrown up out of the composer into its place, as in Messages (`utils/sendFlight.ts`, `context/SendFlightContext.ts`).

- **Who launches.** The composer, as it adds the optimistic row: it picks the row's store id (`ChatMessage.rowId`, `local_send_…`) and records where the text sat in the textarea (`textareaTextBox`, a hidden copy of the textarea's content box, since a textarea exposes no text geometry), before the input clears. A steered message launches from its card's text (a "pad" the card registers) when the agent reads it, keyed by the echo's id.
- **Who lands.** The user bubble, through a ref (`useSendFlightLanding(message.rowId)`). The launch is taken once: a remount (LazyMessageRow), a history row, another device's message or an assistant row finds nothing. A launch not landed within 2 s is dropped. Under `prefers-reduced-motion: reduce` nothing is launched.
- **A copy flies, not the bubble.** The composer is outside the scroll pane, which clips its rows (`contain: paint`), and a transform on a row would grow the pane's scrollable area mid-flight. A clone of the landed bubble, inside a bare `.chat-message.user` (the ancestry the skins draw a user bubble under), is fixed to the viewport on `<body>`; the real bubble holds its place at opacity 0 for the same 480 ms. Only transform and opacity animate. Layout is untouched, so the scroll anchor, `useReadingPositionOnResize` and the lazy rows' measurements stay valid.
- **Scroll.** Landing makes the send's scroll to the end at once (before paint), instead of 50–100 ms later, so the bubble is measured where it rests. If the transcript still scrolls under a flight (a reply's first row), the copy re-places itself over its bubble on each `scroll` event and lands on it. A bubble whose bottom edge would rest out of view does not fly.
- **Geometry** (pure, tested): FLIP about the bubble's bottom-right corner; a uniform scale (the copy's text wraps to the bubble, not the composer, so fitting both sides would smear it) of origin width / bubble width within [0.5, 1]; a copy wider than its text starts where the text starts.
- **Motion, per axis, as in Messages.** Across and scale follow a critically damped spring (ω 24) that is at rest by 300 ms and never overshoots; up follows a soft spring (ζ 0.72, ω 16) with about 4% overshoot, at rest by 480 ms. Both are sampled every 8 ms on one time grid (`sampleCurve`, each scaled to be exactly 1 at its settle time and held there), and each keyframe's transform is built from that sample's across, up and scale. The springs live in the keyframes, played with `easing: 'linear'`: a CSS `linear()` easing is rejected by iOS Safari before 17.2. The copy is solid from the first frame; a fade made it read as a ghost of the bubble.
- **The rows above glide** (`Glide`). The send's scroll to the end moves the rows above the new one up by the scroll's change; instead of jumping there in one frame, the rows the reader can see are drawn that far lower and rise into place on the same vertical spring, so the bubble pushes the transcript up. It starts in the next frame, before it paints, once every scroll the send makes (the landing's, the activity row's) is done, measured from the `scrollTop` recorded at launch. Only those rows animate, by a transform (the rows wrapper is `data-slot="transcript-rows"`); the landing bubble's own row does not, so the copy's target is unchanged. A transformed box counts towards the scrollable area, so nothing glides if any row would be drawn past its end (a send from far up the transcript jumps as before): the area, `scrollTop` and every pinned-to-bottom check stay exactly as without the glide, and no scroll is written. A `pointerdown` or `wheel` on the pane stops it, rows in place; the bubble unmounting (session switch) cancels it with its flight; a send landing mid-glide ends the previous flight and carries each row on from where it is drawn.

Queued messages do not fly: the server's dispatcher sends them, and their row arrives with a history refresh, long after the card left.

## Cards

Every expandable transcript item is one card, `tools/TranscriptCard.tsx`: the agent (`SubagentPanel`), the workflow (`WorkflowPanel`), an opened activity's calls (`transcript/ActivityBlock`), a turn's changed files (`transcript/TurnEnd`), the shell command (`BashCommandDisplay`) and the failed tool result (`ToolErrorDisplay`). A closed activity is no card: one line, and the lines of the files it changed.

| Part | Markup | Shape |
|---|---|---|
| `TranscriptCard` | `data-slot="transcript-card"`, `data-placement` | framed, `overflow: hidden`, exactly as wide as the prose column |
| `TranscriptCardHeader` | `data-slot="transcript-card-header"` | chevron · icon · label · description · status, then the actions (stop) beside the toggle; square, clipped by the card |
| `TranscriptCardBody` | `data-slot="transcript-card-body"` | below a hairline; appears at once (no reveal animation), its bottom corners carry the card radius |
| `TranscriptCardInset` | `data-slot="transcript-card-inset"` | a box inside a body: task, result, phases, script |
| `TranscriptCardRows` | `data-slot="transcript-card-rows"` | an opened activity's calls as rows divided by hairlines |

- **Placement.** A card's frame follows where it sits, carried by context (`useCardPlacement`): `card` in the transcript, `inset` inside another card's body (a shell command in an agent's timeline), `row` inside an opened activity (no frame; the row container pads it, and `MessageComponent` drops its gutter there). A tool renderer never needs to be told.
- **Header on a phone.** Below 640px the description takes a second line, indented to the label, so the label and the status keep the first line and the 24px stop circle always fits beside them. From 640px it is one line.
- **Reveal.** The body only exists while the card is open, so the thinking row's `grid-template-rows` reveal is started from `@starting-style` (0fr) instead of a class toggle. The height grows with the content: no frame shows the reserved space empty, which the old opacity fade (`settings-content-enter`) did. Closing is immediate, since the body unmounts.
- **Themes** style the slots, never the component's Tailwind classes. The stock look is `rounded-lg` card and `rounded-md` inset (the theme's `--radius`); BP Night sets its own radius scale on the slots (THEMING.md, "BP Night radii").

## Card open state: `useDisclosure`

`context/TranscriptSessionContext.ts` carries the session id and a `disclosures` map, created fresh per session in `ChatInterface`. `useDisclosure(key)` is `useState` for a card's open state that survives the row unmounting and remounting. Keys name the card by its tool call or message: `agent:`, `workflow:`, `activity:`, `bash:` + tool id (an activity: its first row's, else that row's timestamp); `files:` + the key of the row a turn end follows (the files card's one-way "Show all"); `thinking:` / `reasoning:` + timestamp. Without a key (an export, a bare render) it is plain local state.

Without it, a card the reader opened came back closed after scrolling away, and its placeholder, still holding the open height, shrank under the reader.

## Long code blocks

A fenced block longer than 30 lines opens collapsed (`transcript/Markdown.tsx`, `utils/codeBlockCollapse.ts`): only its first 20 lines are highlighted and shown, the last of them fading out (a mask, so it works on any block background), with an Expand control below (`codeBlock.expand`). Expanding is one way; there is no collapse back, which would pull the rest of the transcript up under the reader. The state is a `useDisclosure` keyed by a hash of the block's text (`code:`), so an expanded block stays expanded when its row remounts, and its placeholder keeps the right height. An export renders every block whole.

## Controls on a running agent card

Two controls, two meanings, kept apart:

| Control | Where | Effect | Message |
|---|---|---|---|
| Stop (`tools/StopTaskButton.tsx`) | end of the agent/workflow card's header row | stops that task alone; the turn carries on | `chat.stop-task` |
| Move to background (`tools/MoveToBackgroundButton.tsx`) | own row under a foreground agent or shell card | the call returns now; the work keeps running as a background task | `chat.background-task` |

Stop and the background-tasks strip's per-task ✕ and "Stop all" share one set of actions, `stopTask` and `stopAllBackground` in `context/ToolCardActionsContext.ts` (`createTaskStopActions`, provided by `ChatInterface` for the open session), and read the task id the same way (`readBackgroundTaskId`: the live stream's id, else the launch acknowledgement's). The card's stop renders only for a running task in a live session, and never for a Codex agent, which no request can stop. On a narrow phone (466px) the header's description truncates to make room for the 24px stop circle, whose hit area reaches 40px.

## Thinking rows

`transcript/Reasoning.tsx` draws one line, as the CLI does: "Thought 14s" and, while closed, the summary's first line (`utils/thinking.ts`). Thinking is part of an activity: a closed activity says "Thought 14s" and the first line itself when the thinking is all it holds, and an activity of one thinking block opens straight to the thought. The seconds run from what Claude was answering (the tool result it read, else the previous message) to the thinking block. Themes target the semantic classes `reasoning-trigger`, `reasoning-label`, `reasoning-seconds` and `reasoning-summary`; keep those names.

## Typography

`src/index.css`, `.chat-message`: no automatic hyphenation, `line-break: strict` (Chinese punctuation never starts a line), `text-autospace: normal`. Code wraps at spaces first and breaks only tokens too long for the line (`overflow-wrap: anywhere`), never `word-break: break-all`.
