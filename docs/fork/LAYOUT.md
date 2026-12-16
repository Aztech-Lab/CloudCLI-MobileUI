# Layout: three regions, one job each

The chat screen's layout, and the rules that keep it calm. It replaces placement by "wherever there was room" with a model every new control has to fit into.

## What was wrong (audit, 2026-12-16)

The audit used one synthetic agent turn: a request, a thought, four reads and a search, four checklist updates, three edits, two test runs, a new file and a summary. It was measured in the sandbox at 466×678 (Duo, one screen), 890×626 (spanned) and 1440×900 (desktop).

- **Session controls sat in five places.**
  - The header held the title and the view tabs.
  - A floating bar over the transcript held the context meter and Export.
  - A floating checklist capsule hung under that bar and covered the first user message.
  - A half-tab on the right edge opened quick settings.
  - The composer held the model and mode pills.

  The floating controls came in four shapes: a circle, a square, a pill and a half-tab. On the desktop they sat at the far edge of the window, outside the reading column they belonged to.
- **Live state was split between the top and the bottom.**
  - The checklist sat top right, the background tasks top left.
  - The activity tab (step, time, tokens, Stop) sat above the composer.
  - To follow a run, the eye had to jump between them.
- **The transcript had no grammar.** Each row chose its own look.
  - Tool calls came in five styles: a carded group (`R Read x2`), a line with a left rule (`Grep / …`), a second line for the same call's result (`Grep / Found 0 files`), a carded command with an italic caption, and a checklist with a left rule around an inner card.
  - Every prose segment carried its own footer (copy · MD · model). Every turn opened with a `CLAUDE 7:00:12 AM` label.
  - The checklist was drawn again on every update. The four snapshots took one of the turn's 4.1 screens on the phone.
  - What the turn changed was scattered: `Edit / csv.ts +2 −3` lines sat between reads and commands, and nothing gathered them.
- **Regions had no edges.** The dividers between the sidebar and the main area, and between the header and the transcript, were near-invisible. The sidebar's project row overflowed by 16px, so the list grew a horizontal scrollbar (fixed in 9621a8a).

## The model

| Region | Its one job | What lives there |
| --- | --- | --- |
| **Header** | Which session this is | Menu, title and project. On the right: context meter, Export, view tabs (icons only on a phone) |
| **Transcript** | What happened | Turns, in one reading column. Nothing floats over it except the ↓ button |
| **Dock** | What is happening now, and what you say next | Background tasks, run tray (step, time, tokens, checklist), composer |
| **Sidebar** | Where else you can go | Unchanged in structure |

Rules that follow from it:

1. **A control lives in the region whose job it serves.**
   - The context meter and Export describe the session, so they belong in the header.
   - The checklist and background tasks are about the run in progress, so they belong in the dock.
   - Nothing floats over the transcript except the ↓ button, which belongs to scrolling.
2. **Regions are separated by one divider, and nothing inside a region uses one.** The divider is `--n-divider`, 1 CSS px. Inside a region, spacing and surfaces do the separating.
3. **One reading column.** The transcript and the dock share one column width and one left edge: 760px max on the desktop, the full width less 12px gutters on the phone. The header spans the main area.
4. **No feature is removed.** Everything listed in the audit is still reachable, in the region where it belongs.
5. **Quick settings keeps its edge handle.** It is app-wide, not about the session, and the user drags it to where they want it, so it is not moved into the header.

## Transcript grammar

A transcript is a list of **turns**. A turn is a user message followed by everything the agent did until the next user message. The rows of a turn come from a projection (`utils/transcriptTurns.ts`), which replaces `groupConsecutiveTools`.

| Row | What it is | Look |
| --- | --- | --- |
| **User message** | What was asked | Right-aligned bubble on a filled surface, no border. Time, copy, edit and branch appear on hover, or on a tap on touch screens |
| **Prose** | What the agent said | Full column width, 15.5px. No speaker label, no per-segment footer |
| **Activity** | What the agent did between two prose segments | Any run of tool calls, thinking and checklist updates, of any kind, drawn as **one** block in **one** style (below) |
| **Turn end** | What the turn produced | One meta line (time · model · copy the turn's prose) and, when files changed, the files card |

### Activity

- **Collapsed** (the default), an activity is a single muted line: chevron, icon, then a summary of what was done.
  - The summary counts by verb, in a fixed order: `Thought 6s · Read 4 files · Searched 1 · Ran 2 commands · Updated checklist`.
  - A run of a single call shows that call's own one-liner instead (`$ npx vitest run src/export`).
- **Edits stay visible under the summary**, one line each: `✎ csv.ts +2 −3`. They are the results a reader cares about. Tapping one opens its diff.
- **Expanded**, the block lists every call as its existing row, and each row opens to its detail (the diff, the command output), exactly as before. Nothing that was shown before is lost; it is folded.
- **While the run is live**, the last activity's summary names the call in progress with a spinner (`Reading nightly.ts…`).
- **Checklist updates** count in the summary only. The live checklist belongs to the dock's run tray; the turn end records the final state.

### Turn end

- **Meta line:** time, model and copy (the turn's prose as markdown), once per turn and muted.
- **Files card:** `Changed 4 files +86 −31`, then one row per file (icon: M for an edit, A for a new file; the path with its folder dimmed; the counts, `+` green and `−` red). Tapping a row opens the file's diff. A path is never absolute: inside the project it is relative to the project, outside it (another worktree, `~/.claude`) relative to the folder the turn's outside files share; the row's tooltip keeps the full path.
  - The data comes from the turn's Edit, Write, MultiEdit and NotebookEdit calls, and from its Bash calls' `bashEditDiff`: the diff Claude Code itself takes of what a command changed on disk (in `auto` and `bypassPermissions` modes, or with `bashEditDiffEnabled`). A `sed -i` or a heredoc is listed like an Edit.
  - A command the CLI does not diff (a lone `git checkout`, a mode without the diff) is not seen. A later step could take the server's `git diff --stat` at the end of the turn.

### As built: where it differs, and why

The grammar above is implemented in `utils/transcriptTurns.ts`, `transcript/ActivityBlock.tsx` and `transcript/TurnEnd.tsx` (TRANSCRIPT.md, "Rows"). It differs in these points:

- **Plans and questions stay rows of their own**, like agents and workflows (`ExitPlanMode`, `AskUserQuestion`). The reader has to read or answer them; folded into a muted line they would hide a decision.
- **A single call reads verb first** (`Ran npx vitest run src/export`, `Read csv.ts`), not `$ …`: one grammar for every call, and every verb is a translated string.
- **Changed files are named once.** The summary leaves out its `Edited`/`Wrote` counts when the edit lines under it list those files, unless editing was all the run did.
- **Edit lines hide while the activity is open.** The opened rows show the same edits, each opening to its diff; listing them twice would only add height.
- **Failures are counted** in the summary (`· 1 failed`, in the error colour). Folded into a muted line, a failed call would otherwise not show at all.
- **Move to background** stays under a closed live activity whose call in progress is a foreground shell, so no feature is lost to the fold.
- **Thinking.** The "expand thinking" preference opens every activity that holds thinking, and an activity of one thinking block opens straight to the thought.
- **The files card shows eight files**, then a one-way `Show all N`. One way, like a long code block, because folding back would pull the transcript up under the reader. It also reads Codex's `ApplyPatch`, and a Bash call's `bashEditDiff` (2026-12-16: a session that edited through Bash showed almost no files).
- **No turn end that says only the time.** A turn of errors alone has no model, prose or files, and its error row already carries the time.
- **The turn end's time is hour:minute.** Your message's meta row keeps the seconds.
- **Prose stays 15px in the night themes**, not 15.5px. The prose size was out of scope for this change.
- **Motion.** The chevron turns on the iOS curve, and the opened rows fade in (opacity); they do not grow with `grid-template-rows`. The rows mount on open and unmount on close, as every card body does (TRANSCRIPT.md, "Cards"), so a closing height animation would have nothing left to animate.
- **Themes.**
  - Your bubble is one token, `--n-bubble-fill`, which replaces the bubble's line and glow tokens.
  - The stock theme's `transcript.avatars` now draws only your avatar: the agent's avatar was part of the removed `CLAUDE` header.
  - The night themes hide the copy control's `MD` tag on the turn end, as they already did on your bubble. The format picker beside the copy control stays.

## Dock

From the top down: background tasks strip, run tray, composer.

- **Run tray**, shown while a turn runs:
  - **Header:** spinner, the step in progress, elapsed time, ↓ tokens and Stop. It is the activity tab's content.
  - **With a checklist:** a `Done N` summary row that expands, the current step with a spinning ring, the next two pending steps with `+N`, and a progress bar.
  - **Completing a step:** the tick draws, a strike-through sweeps across, the row collapses into the count, and the next row starts spinning.
  - **Size:** at most four rows (about 150px). A tap on the header folds the tray to one line. It sits in the layout flow, so it pushes the transcript up instead of covering it.
- **After the turn**, a checklist that is not finished stays as a one-line tray: `Checklist 3/5 · next: …`. A finished one leaves the dock.

## Motion

- All motion is transform, opacity and `grid-template-rows` (for collapse), on the iOS curve `cubic-bezier(0.32, 0.72, 0, 1)`.
- One owner per property.
- Nothing moves under `prefers-reduced-motion`.

## What moved where

| Before | After |
| --- | --- |
| Context meter, Export: floating over the transcript, top right | Header, right side, through a session-tools slot (`shared/context/HeaderToolsContext.ts`) |
| Checklist capsule: floating, top right | Dock, run tray |
| Background tasks strip: sticky, top left of the transcript | Dock, above the run tray |
| Activity tab above the composer | Run tray header |
| `CLAUDE time` label on every turn | Removed. The time moves to the turn end |
| copy · MD · model under every prose segment | Once, at the turn end |
| Five tool-row styles | One activity style |
| A checklist card on every update | A count in the activity summary, plus the live run tray |
| Edits scattered among the other tool rows | Visible lines under their activity, and the files card at the turn end |

## Verification

- **Screens:** sandbox screenshots of the synthetic turn at all three sizes, before and after.
- **Behaviour to keep:**
  - lazy rows still measure before they become placeholders;
  - a stream tick still re-renders only the rows it changed (the projection reuses row objects, as the tool-group cache did);
  - the reading position holds across fold and unfold.
- **Tests:** unit tests for the projection; the full client suite; the smoke check, which opens a session and sends a message in the built app.
