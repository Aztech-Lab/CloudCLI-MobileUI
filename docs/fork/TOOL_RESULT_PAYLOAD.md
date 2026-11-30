# Tool results: what the client is sent

A tool call's result reaches the client in two parts:

- `content`: the text the model saw, which the result card shows. It is capped at 40,000 characters (`truncateOutput`) and is otherwise untouched.
- `toolUseResult`: the tool's structured output, as Claude Code records it. Here an Edit records the whole file before and after, a Read the file's text, an agent its token usage, and a Write the content it wrote.

The cards draw almost none of `toolUseResult`. A diff view is built from the call's input and a Read card shows `content`. Yet on a tool-heavy turn `toolUseResult` was most of the bytes: two thirds of what the socket carried, measured below. The server now sends only the fields the client reads.

## The allow-list

`shared/toolUseResult.ts` is imported by both sides: the server by relative path, the client as `@shared/toolUseResult`. It holds:

- `TOOL_USE_RESULT_FIELDS`: tool name → the fields kept. A tool that is not listed keeps nothing, and neither does a field that is not listed for its tool.
- `pickToolUseResult(toolName, value)`: a pure function that returns exactly those fields. A field is kept only when it has its declared type, because the provider's JSON is untrusted. It returns `undefined` when nothing is kept or the tool is not known.
- `ToolUseResultSummary`: the type of what is sent. The client types `toolUseResult` with it, so reading a field the server does not send fails `tsc`.

| Tool | Fields kept | Read by (src/modules/chat) |
|---|---|---|
| Bash | `backgroundTaskId` | `utils/backgroundTasks.ts` `readBackgroundTaskId`: pairs a backgrounded command with its card |
| Bash | `bashEditDiff` | `tools/BashEditDiff.tsx`: the files the command changed |
| Agent, Task | `agentId`, `taskId` | `readBackgroundTaskId`: a background agent is addressed by its `agentId`, a remote one by `taskId` |
| Agent, Task | `isAsync` | `tools/SubagentPanel.tsx`: a launch acknowledgement is not the agent's answer |
| Workflow | `taskId` | `readBackgroundTaskId`; `hooks/useChatMessages.ts` maps the task to its call for `updated` events |
| Workflow | `runId` | `tools/WorkflowPanel.tsx`: the run whose agent timeline it fetches before history has the journal |
| Monitor | `taskId` | `readBackgroundTaskId`, `useChatMessages.ts` |
| Grep, Glob | `numFiles`, `filenames` | `tools/configs/toolConfigs.ts`: "Found N files" and the file list |

`Task` is the Agent tool's name in older transcripts. Every other tool keeps nothing: Edit, MultiEdit, Write, Read, TodoWrite, WebFetch, WebSearch, AskUserQuestion, the Task* checklist tools, MCP tools and any other tool.

## Where it is applied

`projectToolUseResult` (`server/shared/message-unification.ts`) calls `pickToolUseResult` and then caps each kept string, since one line of a Bash edit diff can be a whole minified file. It is applied once per path, each time at the point where a row is finished:

- **Live, every provider:** `createLiveToolUseResultProjector`. The runtime service builds one per runtime context and wraps the provider's `normalizeMessage` with it. That wrapper is where every provider's stream becomes rows, so the run's replay buffer, every watching socket and the agent API all receive the trimmed row. A live result row names only its call's id, so the projector remembers the tool of each call whose result is still to come. It remembers only calls to tools that keep a field, and forgets each call when its result arrives.
- **History, Claude and Codex:** `prepareTranscriptMessages`, after the rewrites. Those rewrites still read the full result: the user's answers to `AskUserQuestion`, and the task list that `TaskCreate`/`TaskList` return.
- **History, Cursor:** `normalizeCursorBlobs`, where it attaches each result to its call. That reader has no transcript pass.

Codex and OpenCode do not produce a `toolUseResult`. The server reads the parts it needs (subagent and workflow indexing, background launches, the session's background tasks) from the raw transcript rows and SDK events, before any of this, so it is not affected.

## Keeping it honest

- `src/modules/chat/tests/toolUseResultAllowList.test.ts` scans the client source and fails in two cases:
  - the client reads a field that no tool keeps, or stops reading one that a tool keeps;
  - a read goes around the type: a cast, an index, an `unknown` or `any` declaration, or the value under another name.

  Write a read as `toolUseResult?.field`.
- `server/shared/tests/fixtures/tool-use-results.json` gives one realistic result per tool type and the summary the client must receive for it. Three tests share it:
  - `server/shared/tests/tool-use-result.test.ts`: the function, the live projector and the transcript pass;
  - `server/modules/providers/tests/claude-tool-use-results.test.ts`: Claude end to end, live through the runtime service and history through `fetchHistory`;
  - `src/modules/chat/tests/toolUseResultParity.test.tsx`: every card renders the same markup, with all sections expanded, from the summary as from the whole result, in both the history and the live shape.

To read a new field: add it to `ToolUseResultSummary` with its type check, list it under each tool that produces it, add it to the fixture's `expected`, and read it as above.

## Measured

Server code was run in-process on synthetic data with Claude Code's result shapes. The turn has 31 tool calls: 8 Reads of 400-line files, 8 Edits of 500-line files, a MultiEdit, 2 Writes, 3 Bash commands (one backgrounded, one with an edit diff), 2 Greps, a Glob, a TodoWrite, a WebFetch, 2 Agents, a Workflow and a Monitor. The long session is 30 such turns.

| | Before | After |
|---|---|---|
| Live turn on the socket | 1,086 KB, 714 KB of it `toolUseResult` | 374 KB, 2 KB of it `toolUseResult` |
| Live turn `JSON.stringify` / `JSON.parse` | 4.9 / 2.4 ms | 1.7 / 0.8 ms |
| History, first page (20 rows) | 322 KB | 46 KB |
| History, whole session | 32.5 MB; stringify 257 ms, parse 99 ms | 11.2 MB; stringify 93 ms, parse 40 ms |

What remains is the call inputs and the result text. Both are drawn, so they stay as they are.
