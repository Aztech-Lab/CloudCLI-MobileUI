import assert from 'node:assert/strict';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';

/**
 * A session started in the Claude desktop app keeps its list with the app's plan tool. The
 * Claude reader turns each call into the TodoWrite snapshot it states, on the one path both the
 * live stream and history take, so a live card is the checklist card from the first call.
 */
test("the reader turns the desktop app's plan call into a TodoWrite snapshot", () => {
  const reader = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const [call] = reader.normalizeMessage({
    type: 'assistant',
    uuid: '5a0c0000-0000-4000-8000-00000000d001',
    timestamp: '2026-12-06T10:00:00Z',
    message: {
      role: 'assistant',
      content: [{
        type: 'tool_use',
        id: 'toolu_plan',
        name: 'mcp__ccd_turn__update_plan',
        input: { items: [{ content: 'Install Node 22', status: 'in_progress' }, { content: 'Start the server', status: 'pending' }], scope: 'continuation' },
      }],
    },
  }, 'session-1');

  assert.equal(call.kind, 'tool_use');
  assert.equal(call.toolName, 'TodoWrite');
  assert.equal(call.toolId, 'toolu_plan');
  assert.deepEqual(
    (call.toolInput as { todos: Array<{ content: string; status: string }> }).todos.map(({ content, status }) => `${status}:${content}`),
    ['in_progress:Install Node 22', 'pending:Start the server'],
  );
});
