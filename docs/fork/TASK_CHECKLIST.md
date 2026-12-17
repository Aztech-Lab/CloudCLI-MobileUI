# Task checklist

On a long run you want to see, at a glance, what the agent is doing now and what is still to come,
as the desktop app shows it: one live checklist under the latest message, ticking as it goes, and
an activity line naming the current step with its time ("··· Writing supervise.sh 5m 23s"). The
checklist cards in the transcript stay (they are the history); this is the one list that is
current.

## Where the list comes from

The agent keeps it with its checklist tools: Claude Code's task tracker (`TaskCreate`,
`TaskUpdate`, `TaskList`, `TaskGet`, one entry per call), `TodoWrite` (the whole list per call),
Codex's plan (`update_plan`, which the Codex reader already turns into `TodoWrite`), and the Claude
desktop app's plan tool (`mcp__ccd_turn__update_plan`, `{ items: [{ content, status }] }`, the whole
list per call), which a session started in the desktop app keeps its list with: without it such a
session showed no panel here, though the desktop app showed its list.

The Claude reader turns each desktop plan call into the `TodoWrite` snapshot it states as it parses
the call (`asChecklistCall` in `shared/checklist.ts`, a table of such aliases), as the Codex reader
does with `update_plan`. Live stream and history take that one path, so a live card is the checklist
card from the first call, and nothing past the reader knows the alias.

Claude Code gives a non-interactive run no checklist tools unless `CLAUDE_CODE_ENABLE_TODO_TOOLS`
is set, so an agent driven from here never kept a list and the panel had nothing to show (the
desktop app gives its agents its own plan tool instead). `buildClaudeSdkEnv` turns them on for
every Claude run; a host value still wins. Verified against a real CLI run: with the variable its
tools include `TaskCreate` and friends, and the agent tracks a multi-step task with them.

Having the tools was not enough: they are deferred (loaded through ToolSearch) and the CLI only
nudges, so in a long real session the agent never once loaded them. Every Claude run from here
therefore appends a short instruction to Claude Code's own system prompt (`TASK_LIST_PROMPT` in
`claude-sdk-options.ts`): keep a task list for any request with two or more parts, load the tools
first, tick each task off as it finishes, close the list out before the final reply, and skip it
for plain questions and one-line edits. Measured against the real CLI (three small multi-step
tasks, three plain questions, several rounds): without it, no lists at all; with it, a list on
every multi-step task and none on the questions. The close-out sentence was added after the agent
left finished tasks open; with it, a task stays open only when its work really did not finish.

`shared/checklist.ts` replays those calls into the list they describe, and both sides use it:

- **History.** The server rewrites each task-tracker call onto a `TodoWrite` snapshot of the list
  at that point (`prepareTranscriptMessages`, server/shared/message-unification.ts).
- **Live.** No server pass rewrites the live stream: its task calls arrive raw, their results as
  rows of their own. `currentChecklist(messages, resultsByToolId)` adopts each `TodoWrite` snapshot
  and applies each task call on top, so a list that began before the page loaded (a snapshot) goes
  on ticking live.

A `TaskUpdate` names the id its `TaskCreate` got, which only the create's result carries. The
live stream sends each result's structured part through an allow-list (docs/fork/
TOOL_RESULT_PAYLOAD.md) that used to keep nothing for these tools; it now keeps `task` for
`TaskCreate` and `TaskGet` and `tasks` for `TaskList`. The server's own replay reads the same
picked fields, so both sides replay the same data.

**Rounds.** Claude Code's tracker keeps every task of the session, so on a long session the list
grew to dozens of finished tasks from earlier requests: the tray's `N done` counted them all, and
every card in the transcript listed them. The list is now the current round's: a message of yours
(`startsRound`, a `text` row with `role: 'user'`, the same test as "since your last message"
below) starts a round once the list is finished, and the replay drops its steps there. A message
sent while a step is still open is more work for the same list: nothing is dropped and the new
steps join the old ones, so you see both requests whole. (Until 2026-12-16 every message dropped
the finished steps, so a second request sent mid-list took the first one's done steps out of the
tray.) A finished task the list does not hold (a `TaskList` restating the whole tracker, a
`TaskGet`, an update of an old task) belongs to an earlier round and stays out. The dropped steps
are kept aside, so an update that does not restate the status (a rename) still knows the step is
done and leaves it out; one that reopens it (`in_progress`, `pending`) brings it back. Before that,
a finished task renamed a round later sat in the tray as `0/1 · Next: …` (2026-12-16). A whole `TodoWrite`
snapshot is the agent's own statement of its list and is taken as it is. Both replays (the
server's history rewrite and the client's `currentChecklist`) go through `ChecklistState`, so a
history card and the live tray agree on where a round starts.

## What shows

`utils/taskChecklist.ts` (pure) turns the session's messages into the panel's view: the entries,
how many are done, the current step (the one in progress, else the first pending), and whether it
shows at all. It shows while the list is the current one: the agent touched it since your last
message, or it still has steps to do. A finished list that a new message has moved past goes.

In the transcript each checklist call is one activity line (`Updated checklist Write the docs… —
1/3`, docs/fork/LAYOUT.md "Transcript grammar"); a tap opens its card, which lists that round's
steps only.

- **Run tray** (`composer/RunTray.tsx`, docs/fork/LAYOUT.md "Dock"): the activity tab above the
  composer, grown into a tray. The list lives where the live work is shown: the step, the elapsed
  time and the output tokens are in its header, the steps right under them.
  - While a turn runs:
    - the header names the step in progress (its present-tense wording, else its text) in place
      of the rotating action words;
    - under it: a `N done` row that unfolds the done steps, the current step with a spinning ring,
      and the next two pending steps, the last with `+N` for the rest; then a progress bar.
  - When the agent ticks a step off, the row's ring closes, a tick draws and a strike-through
    sweeps across. The row stays for 0.9 s, then folds into the count, and the next step starts
    spinning.
  - At most four rows, about 150px. A tap on the header folds the tray to its one line.
  - When the turn ends with background work still running (agents, shells), the tray names that
    work, and a list with steps left stays open under it, its current step still spinning: the
    agents are often the ones working through it. A finished list is not kept up by background
    work. (Fixed 2026-12-17: background mode hid the list, so it vanished exactly while the
    agents worked through it.)
  - After the turn, a list with steps left stays as one folded line, `Checklist 3/5 · Next: …`,
    and a tap opens it. A finished list leaves with the turn.
  - It is in the composer's flow, so it pushes the transcript up instead of covering it.
  - History:
    - It used to be a capsule floating at the transcript's top right. It covered the first lines
      and was far from the live state.
    - Before that it was docked above the composer as a separate row.

Hooks: `[data-slot="run-tray"]` (with `data-mode`: `turn`, `background` or `checklist`, and
`data-folded`), `run-tray-header`, `run-tray-body` (`data-open`), `run-tray-done`, `run-tray-step`
(with `data-status`: `current` while a turn works on it, `next` when nothing runs, `pending` or
`completed`; `data-visible`; `data-fresh` while just
ticked), `run-tray-step-text`, `run-tray-mark`, `run-tray-more`, `run-tray-progress`.

## Keeping a list on long runs

The list exists only when the agent writes one. For multi-step work in CloudCLI the agent should
create the list at the start and update it as each step finishes; that instruction belongs in the
agent's own memory or project instructions, not in this code.
