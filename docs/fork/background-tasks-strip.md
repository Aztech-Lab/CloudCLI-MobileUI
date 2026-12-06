# Background tasks strip

The strip at the top of the transcript lists the session's running background
work (agents, workflows, commands, monitors), each with its own stop, plus
"Stop all background work". On a phone, several tasks laid out side by side
wrapped into a cluttered block, so with two or more it now collapses to one row.

## Behaviour

| Running | Shows |
|---|---|
| 0 | nothing |
| 1 | the task with its own stop; no "Stop all", which would only repeat it |
| 2+, collapsed (default) | the newest task with its stop, then a toggle at the far right: "3 running" and a chevron |
| 2+, expanded | the same top row; below it, a vertical list of the other tasks (newest first, each with its stop), then "Stop all" (still behind its confirming second tap). The chevron turns over. |

- The list is vertical at every width. It is in the page flow, so opening it
  pushes the transcript down instead of covering it; past `40vh` it scrolls
  inside itself, and "Stop all" stays in view below it.
- Expansion is per session: it belongs to the session it was opened in, and it
  closes by itself when fewer than two tasks remain (it does not reopen when a
  second task starts again).
- Opening never changes the strip's width or corners: the closed list is
  hidden but still takes its width, and the themes give the strip one radius
  and one padding in both states (a wider open padding made it jump sideways).
  Any extra room under the open list sits inside the list, so it grows with
  the transition below.
- The list opens and closes with a 200 ms row-height and opacity transition,
  off under `prefers-reduced-motion`. While closed it is `visibility: hidden`
  and `aria-hidden`, so its buttons are neither focusable nor announced.
- The toggle is one `<button>`: its accessible name is the visible count, with
  `aria-expanded` and `aria-controls`, and a focus ring. With a coarse pointer
  the toggle, every row of the multi-task strip, its ✕ and "Stop all" take
  touches over at least 44x44px, but keep the desktop's size on screen: an
  invisible extension carries the target (`touch-target` in index.css), as iOS
  pads its small controls. Sizing the controls themselves to 44px made the
  strip twice as tall and wide on a phone. The open list spaces its rows 12px
  apart there, so neighbouring targets barely overlap.

## Structure

| Piece | Role |
|---|---|
| `utils/backgroundTasksStrip.ts` | Pure functions. `listStripTasks` merges the transcript's running launch rows with the activity map's tasks that have no row, as one `StripTask` type, newest first (the first is the one the collapsed strip shows). `describeRunningCount` gives the count label. |
| `transcript/BackgroundTaskRow.tsx` | One task: its chip (reveals the row, loads the transcript, or is a plain label for a nested task) and its stop. |
| `transcript/StopAllBackgroundButton.tsx` | "Stop all" and its confirm-on-second-tap state. |
| `transcript/BackgroundTasksStrip.tsx` | Layout, the toggle, and the per-session expansion state. |

The stops go out through `stopTask` and `stopAllBackground` from `context/ToolCardActionsContext.ts`, the same actions the agent and workflow cards' stop buttons use.

## Theme hooks

The BP Night theme styles these through stable selectors, not classes:

| Selector | Element |
|---|---|
| `[data-slot="transcript-top-bar"]` | the sticky band at the top of the transcript holding the strip and Export (docs/fork/TRANSCRIPT.md, "Layers over the transcript") |
| `[data-slot="bg-tasks"]` | the strip (`role="status"`) |
| `[data-slot="bg-tasks-toggle"]` | the toggle; `[aria-expanded="true"]` when open |
| `[data-slot="bg-tasks-count"]` | the count label in the toggle |
| `[data-slot="bg-tasks-list"]` | the region that opens; `[data-state="open"\|"closed"]` |
