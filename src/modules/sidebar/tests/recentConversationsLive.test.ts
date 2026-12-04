import assert from 'node:assert/strict';

import { test } from 'vitest';

import type { Project, RecentConversationListItem } from '@/shared/types';
import { withLiveSessions } from '@/modules/sidebar/utils/recentConversations';

/** The Conversations window kept current by the live session store (docs/fork/SESSION_ACTIVITY.md). */

const row = (sessionId: string, lastActivity: string): RecentConversationListItem => ({
  sessionId,
  provider: 'claude',
  projectId: 'p',
  projectDisplayName: 'repo',
  sessionTitle: `Title ${sessionId}`,
  lastActivity,
});

const store = (sessions: Record<string, string>): Project[] => [{
  projectId: 'p',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'repo',
  isStarred: false,
  sessions: Object.entries(sessions).map(([id, lastActivity]) => ({ id, summary: `Title ${id}`, lastActivity })),
  sessionMeta: { hasMore: false, total: Object.keys(sessions).length },
}];

const ids = (rows: RecentConversationListItem[]) => rows.map((conversation) => conversation.sessionId);

const loaded = [row('a', '2026-12-03T10:00:00.000Z'), row('b', '2026-12-03T08:00:00.000Z'), row('c', '2026-12-02T20:00:00.000Z')];

test('a session active again takes its new time and moves to the top', () => {
  const live = withLiveSessions(
    { conversations: loaded, total: 3, hasMore: false },
    store({ a: '2026-12-03T10:00:00.000Z', b: '2026-12-03T08:00:00.000Z', c: '2026-12-04T00:17:20.000Z' }),
  );

  assert.deepEqual(ids(live.conversations), ['c', 'a', 'b']);
  assert.equal(live.conversations[0].lastActivity, '2026-12-04T00:17:20.000Z');
  assert.equal(live.total, 3);
});

test('a stale store copy never moves a row back in time', () => {
  const live = withLiveSessions(
    { conversations: loaded, total: 3, hasMore: false },
    store({ a: '2026-12-01T00:00:00.000Z' }),
  );

  assert.equal(live.conversations, loaded);
});

test('with more pages unloaded, only sessions inside the loaded span join it', () => {
  const live = withLiveSessions(
    { conversations: loaded, total: 50, hasMore: true },
    store({ fresh: '2026-12-03T11:00:00.000Z', paged: '2026-12-01T00:00:00.000Z' }),
  );

  assert.deepEqual(ids(live.conversations), ['fresh', 'a', 'b', 'c']);
  assert.equal(live.total, 51);
});

test('a window holding the whole feed takes every session it lacks, titled by id when unnamed', () => {
  const projects = store({ restored: '2026-11-01T00:00:00.000Z' });
  projects[0].sessions![0].summary = '  ';
  const live = withLiveSessions({ conversations: loaded, total: 3, hasMore: false }, projects);

  assert.deepEqual(ids(live.conversations), ['a', 'b', 'c', 'restored']);
  assert.equal(live.conversations[3].sessionTitle, 'restored');
  assert.equal(live.conversations[3].projectDisplayName, 'repo');
});

test('an empty window, possibly not loaded yet, takes nothing from the store', () => {
  const live = withLiveSessions({ conversations: [], total: 0, hasMore: false }, store({ a: '2026-12-03T10:00:00.000Z' }));

  assert.deepEqual(live.conversations, []);
  assert.equal(live.total, 0);
});

test('the window keeps its identity when the store holds nothing newer', () => {
  const live = withLiveSessions(
    { conversations: loaded, total: 3, hasMore: false },
    store({ a: '2026-12-03T10:00:00.000Z', b: '2026-12-03T08:00:00.000Z', c: '2026-12-02T20:00:00.000Z' }),
  );

  assert.equal(live.conversations, loaded);
});
