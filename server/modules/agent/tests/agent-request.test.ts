import assert from 'node:assert/strict';
import test from 'node:test';

import { parseAgentRequest, type AgentSessionRow } from '../agent-request.js';

/**
 * parseAgentRequest is the trust boundary of POST /api/agent. The route answers a refusal with its status and
 * error as is, so these pin which refusal wins when several fields are bad, and what an accepted body becomes.
 */

const ROWS: Record<string, AgentSessionRow> = {
  'app-1': { session_id: 'app-1', provider: 'codex', provider_session_id: 'native-1', project_path: '/p' },
  busy: { session_id: 'busy', provider: 'claude', provider_session_id: null, project_path: '/p' },
};

function createLookup() {
  const calls: string[] = [];
  return {
    calls,
    find: (sessionId: string) => {
      calls.push(`find ${sessionId}`);
      return ROWS[sessionId] ?? Object.values(ROWS).find((row) => row.provider_session_id === sessionId) ?? null;
    },
    isProcessing: (sessionId: string) => {
      calls.push(`isProcessing ${sessionId}`);
      return sessionId === 'busy';
    },
  };
}

const parse = (body: Record<string, unknown>, lookup = createLookup()) => parseAgentRequest(body, lookup);
const refusal = (body: Record<string, unknown>) => {
  const parsed = parse(body);
  return parsed.ok ? null : { status: parsed.status, error: parsed.error };
};
const accepted = (body: Record<string, unknown>) => {
  const parsed = parse({ projectPath: '/p', message: 'Run', ...body });
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.value;
};

test('the first bad field wins, in the order the route always checked them', () => {
  assert.deepEqual(refusal({ sessionId: 4, provider: 'gemini' }), { status: 400, error: 'sessionId must be a string' });
  assert.deepEqual(refusal({ message: 'Run', provider: 'gemini' }), { status: 400, error: 'Either githubUrl or projectPath is required' });
  assert.deepEqual(refusal({ projectPath: '/p', message: '   ', provider: 'gemini' }), { status: 400, error: 'message is required' });
  assert.deepEqual(refusal({ projectPath: '/p', message: 'Run', provider: 'gemini', sessionId: 'missing' }), {
    status: 400,
    error: 'provider must be "claude", "cursor", "codex", or "opencode"',
  });
  assert.deepEqual(refusal({ projectPath: '/p', message: 'Run', sessionId: 'missing', permissionMode: 'yolo' }), {
    status: 404,
    error: 'Session "missing" was not found',
  });
});

test('a message that is not a string is refused instead of throwing', () => {
  for (const message of [5, ['x'], { text: 'x' }, true]) {
    assert.deepEqual(refusal({ projectPath: '/p', message }), { status: 400, error: 'message is required' });
  }
});

test('a session is looked up only once the body is sound, and its row decides the provider', () => {
  const lookup = createLookup();
  parse({ message: 'Run', sessionId: 'app-1' }, lookup);
  assert.deepEqual(lookup.calls, []);

  assert.deepEqual(refusal({ projectPath: '/p', message: 'Run', sessionId: 'app-1', provider: 'claude' }), {
    status: 400,
    error: 'Session "app-1" belongs to provider "codex"',
  });
  assert.deepEqual(refusal({ projectPath: '/p', message: 'Run', sessionId: 'busy' }), {
    status: 409,
    error: 'Session "busy" already has a run in progress',
  });
  const continued = accepted({ sessionId: ' native-1 ' });
  assert.equal(continued.sessionRow?.session_id, 'app-1');
  assert.equal(continued.provider, 'codex');
});

test('permission modes are checked per provider, and a request that names none bypasses', () => {
  assert.deepEqual(refusal({ projectPath: '/p', message: 'Run', provider: 'cursor', permissionMode: 'default' }), {
    status: 400,
    error: 'permissionMode must be one of "bypassPermissions" for provider "cursor"',
  });
  assert.deepEqual(
    [accepted({}).permissionMode, accepted({}).permissionModeRequested],
    ['bypassPermissions', false],
  );
  assert.deepEqual(
    [accepted({ permissionMode: 'plan' }).permissionMode, accepted({ permissionMode: 'plan' }).permissionModeRequested],
    ['plan', true],
  );
});

test('flags accept true or "true", and each keeps its own default', () => {
  const defaults = accepted({});
  assert.deepEqual(
    [defaults.stream, defaults.cleanup, defaults.unattended, defaults.createBranch, defaults.createPR],
    [true, true, true, false, false],
  );
  const sent = accepted({ stream: 'false', cleanup: null, unattended: 'no', createPR: 'true' });
  assert.deepEqual([sent.stream, sent.cleanup, sent.unattended, sent.createPR], [false, false, true, true]);
  // Only an explicit false lets a run wait on a form a person answers.
  assert.equal(accepted({ unattended: 'false' }).unattended, false);
  assert.equal(accepted({ branchName: 'feature/x', createBranch: false }).createBranch, true);
});

test('text fields are trimmed where the run reads them trimmed, and passed on as sent otherwise', () => {
  const value = accepted({ message: '  Run  ', effort: ' high ', model: 'm', githubToken: 't' });
  assert.equal(value.message, '  Run  ');
  assert.equal(value.effort, 'high');
  assert.equal(accepted({ effort: '  ' }).effort, undefined);
  assert.deepEqual([value.model, value.githubToken, value.projectPath], ['m', 't', '/p']);
});
