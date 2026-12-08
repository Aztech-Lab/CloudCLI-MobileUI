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

## What shows

`utils/taskChecklist.ts` (pure) turns the session's messages into the panel's view: the entries,
how many are done, the current step (the one in progress, else the first pending), and whether it
shows at all. It shows while the list is the current one: the agent touched it since your last
message, or it still has steps to do. A finished list that a new message has moved past goes.

- **Panel** (`transcript/TaskChecklistPanel.tsx`): floats at the top right of the transcript,
  under the context meter and Export, so it stays in view while you scroll back through the run.
  It is out of the top bar's flow: it never pushes the transcript, and folded it covers only a
  capsule's width. (It used to be sticky at the transcript's bottom, over the newest lines, then
  briefly docked above the composer, which took a row of height from a phone's transcript.)
  - Folded: a capsule, `3/7` and the current step, with a chevron. Unfolded: a card below it,
    over the transcript, with every step and the desktop app's marks: a ticked circle when done, a
    filled ring while in progress, a dashed circle while pending; long lists scroll inside it.
  - It starts folded on every width (open, it would sit over the text); a tap on the capsule turns
    it either way for the rest of the session's view.
- **Activity tab:** while a step is in progress the tab names it (its present-tense wording, else
  its text) in place of the rotating action words, with the time as before.

Hooks: `[data-slot="task-checklist"]` (with `data-open`), `task-checklist-header`,
`task-checklist-progress`, `task-checklist-item` (with `data-status` `pending`, `in_progress` or
`completed`), `task-checklist-mark`.

## Keeping a list on long runs

The list exists only when the agent writes one. For multi-step work in CloudCLI the agent should
create the list at the start and update it as each step finishes; that instruction belongs in the
agent's own memory or project instructions, not in this code.
