#!/usr/bin/env node
// A stand-in Claude Code CLI speaking the SDK's stream-json protocol, for tests that drive the
// real Agent SDK (CLAUDE_CLI_PATH / pathToClaudeCodeExecutable) and for the smoke sandbox.
//
// What it does, as the real CLI does:
// - answers every control request; `initialize` with the fields the SDK reads, `stop_task` by
//   stopping the task (task_notification `stopped`), `interrupt` by ending the turn early;
// - runs one turn per message read from stdin: `init`, the echo of the message (the SDK passes
//   --replay-user-messages), an assistant answer, `result`; a message that arrives mid-turn is
//   read at the next step and echoed then;
// - records every row in the session's transcript under CLAUDE_CONFIG_DIR (or ~/.claude);
// - background work outlives the turn, and each task that finishes reports in a relay turn the
//   CLI starts on its own, also after stdin has closed: a CLI with background work does not exit
//   when its stdin ends, it waits for the work (FAKE_EXIT_ON_EOF=1 makes it exit at once).
//
// Keywords in a message start background work in its turn:
//   "bg <n>"   n background agents, each finishing after FAKE_TASK_MS (default 1500)
//   "monitor"  a Monitor that never finishes, reports a heartbeat every FAKE_HEARTBEAT_MS and,
//              like the Monitor the real CLI acknowledges without stopping, ignores stop_task
//
// FAKE_CLAUDE_LOG names a file that gets one line per event: "<iso> pid=<pid> <event> ...".
import { appendFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';

const env = process.env;
const TASK_MS = Number(env.FAKE_TASK_MS ?? 1500);
const STEP_MS = Number(env.FAKE_STEP_MS ?? 30);
const STEPS = Number(env.FAKE_TURN_STEPS ?? 1);
const HEARTBEAT_MS = Number(env.FAKE_HEARTBEAT_MS ?? 400);
const EXIT_ON_EOF = env.FAKE_EXIT_ON_EOF === '1';
const MODEL = 'claude-opus-4-5';

const argv = process.argv.slice(2);
const argOf = (name) => {
  const joined = argv.find((arg) => arg.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const sessionId = argOf('--resume') ?? argOf('--session-id') ?? randomUUID();

const log = (event) => {
  if (env.FAKE_CLAUDE_LOG) appendFileSync(env.FAKE_CLAUDE_LOG, `${new Date().toISOString()} pid=${process.pid} ${event}\n`);
};
log(`start session=${sessionId}`);
process.on('exit', (code) => log(`exit code=${code}`));
process.on('SIGTERM', () => { log('sigterm'); process.exit(143); });

const cwd = process.cwd();
const projectDir = path.join(env.CLAUDE_CONFIG_DIR ?? path.join(env.HOME, '.claude'), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(projectDir, { recursive: true });
const transcript = path.join(projectDir, `${sessionId}.jsonl`);
let parentUuid = null;
const record = (row) => {
  const uuid = row.uuid ?? randomUUID();
  appendFileSync(transcript, `${JSON.stringify({ parentUuid, isSidechain: false, userType: 'external', cwd, sessionId, version: '2.1.40', gitBranch: 'main', timestamp: new Date().toISOString(), ...row, uuid })}\n`);
  parentUuid = uuid;
};
const out = (message) => process.stdout.write(`${JSON.stringify({ session_id: sessionId, uuid: randomUUID(), ...message })}\n`);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const textOf = (message) => (typeof message.content === 'string' ? message.content : (message.content ?? []).map((block) => block.text ?? '').join(''));

// ---- Turns ------------------------------------------------------------------------------------

const inbox = [];
let turnRunning = false;
let interruptRequested = false;
let stdinOpen = true;

const echo = (entry) => {
  out({ type: 'user', isReplay: true, uuid: entry.uuid, message: entry.message, parent_tool_use_id: null });
  record({ type: 'user', uuid: entry.uuid, message: { role: 'user', content: textOf(entry.message) } });
};

const assistant = (content) => {
  const message = { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model: MODEL, content, stop_reason: null, usage: { input_tokens: 100, output_tokens: 10 } };
  const uuid = randomUUID();
  out({ type: 'assistant', uuid, message, parent_tool_use_id: null });
  record({ type: 'assistant', uuid, message });
};

const toolResult = (toolUseId, text) => {
  const message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text }] };
  const uuid = randomUUID();
  out({ type: 'user', uuid, message, parent_tool_use_id: null });
  record({ type: 'user', uuid, message });
};

/** One turn: the messages it answers (none for a relay turn), the work they start, its result. */
async function runTurn(entries, label) {
  turnRunning = true;
  interruptRequested = false;
  log(`turn ${label}`);
  out({ type: 'system', subtype: 'init', cwd, tools: ['Bash', 'Agent', 'Monitor'], mcp_servers: [], model: MODEL, permissionMode: 'default', slash_commands: [], apiKeySource: 'none', claude_code_version: '2.1.40', output_style: 'default', agents: [], skills: [], plugins: [] });
  entries.forEach(echo);
  for (const entry of entries) startWorkFor(textOf(entry.message));
  for (let step = 0; step < STEPS && !interruptRequested; step += 1) {
    await sleep(STEP_MS);
    while (inbox.length && !interruptRequested) echo(inbox.shift());
  }
  const text = label === 'relay' ? 'A background task reported in.' : `Answered ${entries.length} message(s).`;
  assistant([{ type: 'text', text }]);
  out({ type: 'result', subtype: interruptRequested ? 'error_during_execution' : 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: text, total_cost_usd: 0, usage: { input_tokens: 100, output_tokens: 10 }, permission_denials: [] });
  turnRunning = false;
  log(`result ${label}`);
  await drain();
}

// What is waiting runs next: messages first, then the relays owed.
let draining = false;
async function drain() {
  if (draining || turnRunning) return;
  draining = true;
  while (!turnRunning && (inbox.length || relaysOwed > 0)) {
    if (inbox.length) {
      await runTurn(inbox.splice(0), 'message');
    } else {
      relaysOwed -= 1;
      await runTurn([], 'relay');
    }
  }
  draining = false;
  exitWhenIdle();
}

// ---- Background work ----------------------------------------------------------------------------

const tasks = new Map();
let relaysOwed = 0;

function startTask(kind, description) {
  const taskId = `task_${randomUUID().slice(0, 8)}`;
  const toolUseId = `toolu_${randomUUID().slice(0, 12)}`;
  const tool = kind === 'monitor'
    ? { name: 'Monitor', input: { command: 'heartbeat', description } }
    : { name: 'Agent', input: { description, prompt: description, run_in_background: true } };
  assistant([{ type: 'tool_use', id: toolUseId, ...tool }]);
  out({ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, task_type: kind === 'monitor' ? 'local_bash' : 'local_agent', description });
  toolResult(toolUseId, `${tool.name} is running in the background (task ${taskId}).`);
  const task = { taskId, toolUseId, kind, timer: null };
  tasks.set(taskId, task);
  log(`task_started ${taskId} ${kind}`);
  if (kind === 'monitor') {
    task.timer = setInterval(() => {
      out({ type: 'system', subtype: 'task_progress', task_id: taskId, tool_use_id: toolUseId, description: 'heartbeat', summary: `heartbeat from pid ${process.pid}` });
      log(`heartbeat ${taskId}`);
    }, HEARTBEAT_MS);
  } else {
    task.timer = setTimeout(() => endTask(taskId, 'completed'), TASK_MS);
  }
}

function startWorkFor(text) {
  const agents = Number(/\bbg (\d+)\b/.exec(text)?.[1] ?? 0);
  for (let index = 0; index < agents; index += 1) startTask('agent', `Background agent ${index + 1}`);
  if (/\bmonitor\b/.test(text)) startTask('monitor', 'Watch the heartbeat');
}

function endTask(taskId, status) {
  const task = tasks.get(taskId);
  if (!task) return;
  clearTimeout(task.timer);
  clearInterval(task.timer);
  tasks.delete(taskId);
  out({ type: 'system', subtype: 'task_notification', task_id: taskId, tool_use_id: task.toolUseId, status, summary: `Task ${taskId} ${status}`, output_file: '' });
  log(`task_${status} ${taskId}`);
  // A finished task reports in a turn of its own; a stopped one does not.
  if (status === 'completed') {
    relaysOwed += 1;
    void drain();
  } else {
    exitWhenIdle();
  }
}

function exitWhenIdle() {
  if (!stdinOpen && !turnRunning && inbox.length === 0 && relaysOwed === 0 && tasks.size === 0) {
    log('idle after eof');
    process.exit(0);
  }
}

// ---- Stdin ---------------------------------------------------------------------------------------

const answer = (requestId, response = {}) => out({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });

const CONTROL = {
  initialize: () => ({ commands: [], output_style: 'default', available_output_styles: ['default'], models: [], account: {}, agents: [], pid: process.pid }),
  interrupt: () => { interruptRequested = true; return {}; },
  stop_task: (request) => {
    const task = tasks.get(request.task_id);
    log(`stop_task ${request.task_id}${task?.kind === 'monitor' ? ' ignored' : ''}`);
    if (task && task.kind !== 'monitor') setImmediate(() => endTask(task.taskId, 'stopped'));
    return {};
  },
};

const lines = readline.createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.type === 'control_request') {
    const handle = CONTROL[message.request?.subtype];
    answer(message.request_id, handle ? handle(message.request) : {});
    return;
  }
  if (message.type === 'user') {
    inbox.push({ uuid: message.uuid ?? randomUUID(), message: message.message });
    void drain();
  }
});
lines.on('close', () => {
  stdinOpen = false;
  log(`stdin closed tasks=${tasks.size}`);
  if (EXIT_ON_EOF) process.exit(0);
  exitWhenIdle();
});
