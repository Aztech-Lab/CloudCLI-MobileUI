# Transcript: reading position, cards and thinking rows

How the chat transcript keeps the reader's place, and what its cards remember. Safari (every iPhone) has no CSS scroll anchoring, so nothing below may rely on the browser absorbing a height change above the reader.

## Rows: real height first, placeholder second

`transcript/TranscriptRow.tsx` is one row: a `LazyMessageRow` holding a message or a collapsed tool group. It is memoized, and every prop is the row's own data or a pane-wide value that keeps its identity, so a stream tick re-renders only the rows it changed.

`transcript/LazyMessageRow.tsx` wraps every row. A row is first laid out with its real content (`measureOnMount`), and only then may the lazy-row observer swap it for a placeholder of exactly the height it measured. Row boxes are `flow-root`, so that height includes the content's margins.

- No `content-visibility` / `contain-intrinsic-size` estimates on `.chat-message`: an estimate that settles to the real height later is a jump in Safari.
- The one exception is "Load all": a long session's whole history is too much to lay out at once, so its older rows start as 100px estimates (`ChatMessagesPane`, `INITIAL_MOUNTED_TAIL_ROWS`).

## Scroll anchor

`utils/scrollAnchor.ts` holds the reader's place as the first `.chat-message` still on screen and its offset from the pane's top (`captureScrollRestoreState`). `restoreAnchor` puts it back; for a reader partway through a long message it keeps the same share of that message above the edge, so a row that reflows shorter still opens where they were.

Two users:

- **Older messages load** (`hooks/useChatSessionState.ts`): the anchor is taken when the rows are inserted, not when the request goes out, so scrolling during the fetch (a fling's momentum) is kept.
  The next older page is *read* ahead: within three screens of the top (`OLDER_PAGE_PREFETCH_SCREENS`) the scroll handler calls `sessionStore.prefetchOlder`, and the `fetchMore` at the top takes that read instead of making it (one per offset, used once; a failed read is simply made again). Only the read moves earlier. The rows still go in at the top, where they always did: inserting them further down would mean a `scrollTop` write mid-fling, and Safari stops momentum on any such write. A prefetched page passes the same "did the history shift" check as a page read at the top.
- **Width changes** (`hooks/useReadingPositionOnResize.ts`): fold/unfold, rotation, sidebar. The anchor is taken whenever scrolling settles and restored in the ResizeObserver callback, before paint. A pane pinned to the bottom stays pinned, through height changes too: the keyboard shrinks the pane from below, and without this the newest messages went under it. For a reader elsewhere a height-only change needs nothing.

### Hidden tab rule

The workspace tabs hide the chat with `display: none`, which reports zero width and zero rects. Zero width is neither a resize nor a position worth taking: the observer and the capture both skip it. The tracked width and anchor live in a ref that outlives the effect, so a fold made while the reader was on another tab is put right when the chat shows again. `useLazyRowObserver` applies the same zero-size rule to row visibility.

### Following the end: `utils/followToBottom.ts`

Opening a session and the ↓ button both use one follower. It scrolls to the end and keeps re-scrolling every frame while the content below still grows (rows measuring as they render, markdown and images settling), until the height is stable for 3 frames or ~1s passes. The first write happens with the pane's scrolling switched off for one frame, which stops an iOS momentum fling that would otherwise carry the pane back up through a plain scrollTop write. A touch or wheel on the pane hands control back to the reader at once. The scroll position is not used for that, because rows growing below briefly leave the pane short of the end.

## Layers over the transcript

Nothing floats over message text. Each layer takes room of its own:

| Layer | Room | Code |
|---|---|---|
| Top bar: the background-tasks strip and Export | a sticky band (`[data-slot="transcript-top-bar"]`, theme background) leading the pane; the text scrolls under the band, not around the pills. Its height is the pane's `scroll-padding-top` (`--transcript-top-inset`), so a message scrolled into view lands below it. With the keyboard up (`html[data-keyboard-open]`, set by `useVisualViewportKeyboardOffset`) it drops Export, and goes away entirely unless background work runs. | `transcript/ChatMessagesPane.tsx`, `hooks/useTranscriptTopBar.ts`, `src/index.css` |
| Activity tab | the pane pads its bottom by the tab's height while it shows | `ChatMessagesPane` |
| Scroll-to-bottom arrow | a round button floating over the pane's bottom edge, with no band behind it; it sits above the activity tab when that shows. Only its place is a layer concern: the tap runs the follower above | `ChatInterface` (`[data-slot="scroll-to-bottom"]`) |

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

Every expandable transcript item is one card, `tools/TranscriptCard.tsx`: the agent (`SubagentPanel`), the workflow (`WorkflowPanel`), the tool group (`transcript/ToolGroupContainer`), the shell command (`BashCommandDisplay`) and the failed tool result (`ToolErrorDisplay`).

| Part | Markup | Shape |
|---|---|---|
| `TranscriptCard` | `data-slot="transcript-card"`, `data-placement` | framed, `overflow: hidden`, exactly as wide as the prose column |
| `TranscriptCardHeader` | `data-slot="transcript-card-header"` | chevron · icon · label · description · status, then the actions (stop) beside the toggle; square, clipped by the card |
| `TranscriptCardBody` | `data-slot="transcript-card-body"` | below a hairline; appears at once (no reveal animation), its bottom corners carry the card radius |
| `TranscriptCardInset` | `data-slot="transcript-card-inset"` | a box inside a body: task, result, phases, script |
| `TranscriptCardRows` | `data-slot="transcript-card-rows"` | a group's children as rows divided by hairlines |

- **Placement.** A card's frame follows where it sits, carried by context (`useCardPlacement`): `card` in the transcript, `inset` inside another card's body (a shell command in an agent's timeline), `row` inside a group (no frame; the row container pads it, and `MessageComponent` drops its gutter there). A tool renderer never needs to be told.
- **Header on a phone.** Below 640px the description takes a second line, indented to the label, so the label and the status keep the first line and the 24px stop circle always fits beside them. From 640px it is one line.
- **Reveal.** The body only exists while the card is open, so the thinking row's `grid-template-rows` reveal is started from `@starting-style` (0fr) instead of a class toggle. The height grows with the content: no frame shows the reserved space empty, which the old opacity fade (`settings-content-enter`) did. Closing is immediate, since the body unmounts.
- **Themes** style the slots, never the component's Tailwind classes. The stock look is `rounded-lg` card and `rounded-md` inset (the theme's `--radius`); BP Night sets its own radius scale on the slots (THEMING.md, "BP Night radii").

## Card open state: `useDisclosure`

`context/TranscriptSessionContext.ts` carries the session id and a `disclosures` map, created fresh per session in `ChatInterface`. `useDisclosure(key)` is `useState` for a card's open state that survives the row unmounting and remounting. Keys name the card by its tool call or message: `agent:`, `workflow:`, `group:`, `bash:` + tool id; `thinking:` / `reasoning:` + timestamp. Without a key (an export, a bare render) it is plain local state.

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

`transcript/Reasoning.tsx` draws one line, as the CLI does: "Thought 14s" and, while closed, the summary's first line (`utils/thinking.ts`). The seconds run from what Claude was answering (the tool result it read, else the previous message) to the thinking block. Themes target the semantic classes `reasoning-trigger`, `reasoning-label`, `reasoning-seconds` and `reasoning-summary`; keep those names.

## Typography

`src/index.css`, `.chat-message`: no automatic hyphenation, `line-break: strict` (Chinese punctuation never starts a line), `text-autospace: normal`. Code wraps at spaces first and breaks only tokens too long for the line (`overflow-wrap: anywhere`), never `word-break: break-all`.
