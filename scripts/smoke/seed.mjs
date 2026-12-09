// Synthetic data for one smoke run: a project with two Claude Code sessions (JSONL transcripts
// in the shape the CLI writes) and a local test user registered through the first-run API.
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const PROJECT_NAME = 'smoke-app';
export const LOGIN = { username: 'smoke', password: 'smoke-check-pass-1' };

/**
 * The two sessions, newest first. `expect` is the text the transcript must show once opened,
 * one string per kind of row: a user turn, a tool call and the assistant's final answer.
 */
export const SESSIONS = [
  {
    id: '5a0c0000-0000-4000-8000-000000000001',
    title: 'Stream the CSV exporter',
    start: '2026-11-28T14:00:00Z',
    expect: ['Please make the CSV exporter stream its rows.', 'wc -l src/export.ts', 'exportCsv now yields one line per row'],
    rows: ({ user, assistant, thinking, toolUse, toolResult }) => [
      user('Please make the CSV exporter stream its rows.'),
      thinking('It joins every row into one string; an async generator keeps memory flat on large tables.'),
      assistant("I'll check the file's size first."),
      toolUse('toolu_smoke_1', 'Bash', { command: 'wc -l src/export.ts', description: 'Count lines' }),
      toolResult('toolu_smoke_1', '4 src/export.ts'),
      assistant('Done: exportCsv now yields one line per row, and all 6 tests pass.'),
    ],
  },
  {
    id: '5a0c0000-0000-4000-8000-000000000002',
    title: 'Keep the login button above the keyboard',
    start: '2026-11-27T09:30:00Z',
    expect: ['The login button hides behind the keyboard on phones.', 'switched the form from 100vh to 100dvh'],
    rows: ({ user, assistant }) => [
      user('The login button hides behind the keyboard on phones.'),
      assistant('I switched the form from 100vh to 100dvh, so the button stays above the keyboard.'),
    ],
  },
];

/**
 * A long session for the perf bench (perf.mjs): `turns` rounds of a user request, a thought, a
 * tool call and its result, and a markdown answer with a list, a code block and every few turns
 * a table, the mix a real coding session has. Deterministic, so two builds see the same rows.
 */
export const longSession = (turns) => ({
  id: '5a0c0000-0000-4000-8000-0000000000aa',
  title: 'Refactor the ingestion pipeline',
  start: '2026-11-20T08:00:00Z',
  rows: ({ user, assistant, thinking, toolUse, toolResult }) => Array.from({ length: turns }, (_, i) => {
    const file = `src/pipeline/stage${i % 17}.ts`;
    const code = Array.from({ length: 6 + (i % 9) }, (_, line) => `  const value${line} = await stage${i % 17}.step(${line}, { retries: ${line % 3} });`).join('\n');
    const table = i % 4 === 0
      ? `\n\n| stage | rows | ms |\n|---|---|---|\n${Array.from({ length: 5 }, (_, r) => `| s${r} | ${(r + 1) * 1200} | ${(r + 3) * 17} |`).join('\n')}`
      : '';
    return [
      user(`Turn ${i + 1}: make ${file} stream its batches instead of buffering them, and keep the retry count per step.`),
      thinking(`The stage buffers every batch in memory before it writes; turn ${i + 1} needs a generator that yields per batch.`),
      toolUse(`toolu_long_${i}`, i % 3 === 0 ? 'Read' : 'Bash', i % 3 === 0 ? { file_path: file } : { command: `rg -n "buffer" ${file}`, description: 'Find the buffering' }),
      toolResult(`toolu_long_${i}`, Array.from({ length: 8 }, (_, line) => `${line + 10}:    buffer.push(batch${line}); // stage ${i % 17}`).join('\n')),
      assistant(`Done with **turn ${i + 1}**. ${file} now streams:\n\n- each batch is yielded as soon as it is read\n- retries stay per step\n- memory stays flat on large inputs\n\n\`\`\`ts\nexport async function* run() {\n${code}\n}\n\`\`\`${table}\n\nAll ${40 + i} tests pass.`),
    ];
  }).flat(),
  expect: [],
});

/** Claude Code's project folder name: the cwd with every non-alphanumeric character as '-'. */
const encodeProject = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

const rowBuilders = () => {
  const message = (role, content) => ({ type: role, message: { role, content } });
  let messageSeq = 0;
  const assistantMessage = (content) => {
    messageSeq += 1;
    return {
      type: 'assistant',
      requestId: `req_smoke_${messageSeq}`,
      message: { id: `msg_smoke_${messageSeq}`, type: 'message', role: 'assistant', model: 'claude-opus-4-5', content, stop_reason: null, usage: { input_tokens: 1200, output_tokens: 300 } },
    };
  };
  return {
    user: (text) => message('user', text),
    assistant: (text) => assistantMessage([{ type: 'text', text }]),
    thinking: (text) => assistantMessage([{ type: 'thinking', thinking: text, signature: 'c21va2U=' }]),
    toolUse: (id, name, input) => assistantMessage([{ type: 'tool_use', id, name, input }]),
    toolResult: (id, content) => ({ ...message('user', [{ type: 'tool_result', tool_use_id: id, content }]), toolUseResult: { stdout: content, stderr: '', interrupted: false } }),
  };
};

/** The JSONL lines of one session: rows chained by parentUuid, six seconds apart, then its title. */
const transcriptLines = (session, cwd) => {
  const startMs = Date.parse(session.start);
  const rows = session.rows(rowBuilders()).map((row, index) => ({
    ...row,
    uuid: `${session.id.slice(0, 24)}${String(index + 1).padStart(12, '0')}`,
    timestamp: new Date(startMs + (index + 1) * 6000).toISOString(),
  }));
  const base = { isSidechain: false, userType: 'external', cwd, sessionId: session.id, version: '2.1.40', gitBranch: 'main' };
  return {
    lines: [
      ...rows.map((row, index) => ({ parentUuid: rows[index - 1]?.uuid ?? null, ...base, ...row })),
      { type: 'ai-title', aiTitle: session.title, sessionId: session.id },
    ],
    endMs: startMs + rows.length * 6000,
  };
};

const projectPaths = ({ claudeDir, workspaces }) => {
  const cwd = path.join(workspaces, PROJECT_NAME);
  return { cwd, projectDir: path.join(claudeDir, 'projects', encodeProject(cwd)) };
};

/** Writes the project folder and the transcripts (both smoke sessions by default); each file's mtime is its last row's time. */
export const writeTranscripts = (dirs, sessions = SESSIONS) => {
  const { cwd, projectDir } = projectPaths(dirs);
  mkdirSync(cwd, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  sessions.forEach((session) => {
    const { lines, endMs } = transcriptLines(session, cwd);
    const file = path.join(projectDir, `${session.id}.jsonl`);
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    utimesSync(file, new Date(endMs), new Date(endMs));
  });
};

/**
 * Appends a user turn and its answer to a session's transcript, timed now, as the CLI does while
 * a turn runs: the server's watcher sees the change and announces the session's new activity.
 */
export const appendTurn = (dirs, session, text) => {
  const { cwd, projectDir } = projectPaths(dirs);
  const { user, assistant } = rowBuilders();
  const base = { isSidechain: false, userType: 'external', cwd, sessionId: session.id, version: '2.1.40', gitBranch: 'main' };
  const now = Date.now();
  const lines = [user(text), assistant('OK.')].map((row, index) => ({
    ...base,
    ...row,
    uuid: `${session.id.slice(0, 24)}${String(now + index).slice(-12)}`,
    timestamp: new Date(now + index).toISOString(),
  }));
  appendFileSync(path.join(projectDir, `${session.id}.jsonl`), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
};

const postJson = async (url, body, token) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`POST ${new URL(url).pathname} answered ${response.status}: ${await response.text()}`);
  return response.json();
};

/** Registers the test user on the fresh server and marks its onboarding done. */
export const registerUser = async (origin) => {
  const { token } = await postJson(`${origin}/api/auth/register`, LOGIN);
  if (typeof token !== 'string') throw new Error('register returned no token');
  await postJson(`${origin}/api/user/complete-onboarding`, {}, token);
};
