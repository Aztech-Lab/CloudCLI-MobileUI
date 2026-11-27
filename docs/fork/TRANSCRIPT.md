# Transcript: reading position, cards and thinking rows

How the chat transcript keeps the reader's place, and what its cards remember. Safari (every iPhone) has no CSS scroll anchoring, so nothing below may rely on the browser absorbing a height change above the reader.

## Rows: real height first, placeholder second

`transcript/LazyMessageRow.tsx` wraps every row. A row is first laid out with its real content (`measureOnMount`), and only then may the lazy-row observer swap it for a placeholder of exactly the height it measured. Row boxes are `flow-root`, so that height includes the content's margins.

- No `content-visibility` / `contain-intrinsic-size` estimates on `.chat-message`: an estimate that settles to the real height later is a jump in Safari.
- The one exception is "Load all": a long session's whole history is too much to lay out at once, so its older rows start as 100px estimates (`ChatMessagesPane`, `INITIAL_MOUNTED_TAIL_ROWS`).

## Scroll anchor

`utils/scrollAnchor.ts` holds the reader's place as the first `.chat-message` still on screen and its offset from the pane's top (`captureScrollRestoreState`). `restoreAnchor` puts it back; for a reader partway through a long message it keeps the same share of that message above the edge, so a row that reflows shorter still opens where they were.

Two users:

- **Older messages load** (`hooks/useChatSessionState.ts`): the anchor is taken when the rows are inserted, not when the request goes out, so scrolling during the fetch (a fling's momentum) is kept.
- **Width changes** (`hooks/useReadingPositionOnResize.ts`): fold/unfold, rotation, sidebar. The anchor is taken whenever scrolling settles and restored in the ResizeObserver callback, before paint. A pane pinned to the bottom stays pinned; height-only changes (keyboard, toolbar) need nothing.

### Hidden tab rule

The workspace tabs hide the chat with `display: none`, which reports zero width and zero rects. Zero width is neither a resize nor a position worth taking: the observer and the capture both skip it. The tracked width and anchor live in a ref that outlives the effect, so a fold made while the reader was on another tab is put right when the chat shows again. `useLazyRowObserver` applies the same zero-size rule to row visibility.

## Card open state: `useDisclosure`

`context/TranscriptSessionContext.ts` carries the session id and a `disclosures` map, created fresh per session in `ChatInterface`. `useDisclosure(key)` is `useState` for a card's open state that survives the row unmounting and remounting. Keys name the card by its tool call or message: `agent:`, `workflow:`, `group:`, `bash:` + tool id; `thinking:` / `reasoning:` + timestamp. Without a key (an export, a bare render) it is plain local state.

Without it, a card the reader opened came back closed after scrolling away, and its placeholder, still holding the open height, shrank under the reader.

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
