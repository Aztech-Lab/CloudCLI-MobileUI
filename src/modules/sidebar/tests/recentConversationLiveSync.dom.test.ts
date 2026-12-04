import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { beforeEach, test, vi } from 'vitest';

import type { Project, RecentConversationListItem } from '@/shared/types';

/**
 * The Conversations list is fetched only when its tab opens, while `projects` is
 * the live session store: a rename from the workspace header and every
 * `session_upserted` frame land there. The list has to fold both in itself, or
 * the highlighted row keeps its old name, and a session that just had a turn
 * keeps the age and place it had when the tab opened ("20hr" while in use).
 */

const recentConversationsResponse = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    recentConversations: () => recentConversationsResponse(),
    archivedProjects: () => Promise.resolve({ ok: true, json: async () => ({ data: { projects: [] } }) }),
    getArchivedSessions: () => Promise.resolve({ ok: true, json: async () => ({ data: { sessions: [] } }) }),
  },
}));

const { useSidebarController } = await import('@/modules/sidebar/hooks/useSidebarController');

const t = ((key: string) => key) as unknown as TFunction;

const conversation = (
  sessionId: string,
  sessionTitle: string,
  lastActivity = '2026-09-22T09:30:00.000Z',
): RecentConversationListItem => ({
  sessionId,
  provider: 'claude',
  projectId: 'project-1',
  projectDisplayName: 'repo',
  sessionTitle,
  lastActivity,
});

const buildProject = (
  summaries: Record<string, string>,
  lastActivity: Record<string, string> = {},
): Project => ({
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'repo',
  isStarred: false,
  sessions: Object.entries(summaries).map(([id, summary]) => ({
    id,
    summary,
    __provider: 'claude' as const,
    lastActivity: lastActivity[id] ?? '2026-09-22T09:30:00.000Z',
  })),
  sessionMeta: { hasMore: false, total: Object.keys(summaries).length },
});

const renderController = (initialProjects: Project[]) => renderHook(
  ({ projects }: { projects: Project[] }) => useSidebarController({
    projects,
    selectedProject: null,
    selectedSession: null,
    activeSessions: new Set<string>(),
    backgroundSessionIds: new Set<string>(),
    isLoading: false,
    isMobile: false,
    t,
    onRefresh: vi.fn(),
    onProjectSelect: vi.fn(),
    onSessionSelect: vi.fn(),
    setCurrentProject: vi.fn(),
    setSidebarVisible: vi.fn(),
    sidebarVisible: true,
  }),
  { initialProps: { projects: initialProjects } },
);

const openConversationsTab = async (initialProjects: Project[]) => {
  const rendered = renderController(initialProjects);
  act(() => {
    rendered.result.current.setSearchMode('conversations');
  });
  await waitFor(() => {
    assert.equal(rendered.result.current.recentConversations.length, 2);
  });
  return rendered;
};

beforeEach(() => {
  localStorage.clear();
  recentConversationsResponse.mockReset();
  recentConversationsResponse.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        conversations: [conversation('session-1', 'Original title'), conversation('session-2', 'session-2')],
        total: 2,
        hasMore: false,
      },
    }),
  });
});

test('a title renamed in `projects` lands on the matching conversation row', async () => {
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Original title', 'session-2': '' })]);

  rerender({ projects: [buildProject({ 'session-1': 'Renamed from header', 'session-2': '' })] });

  assert.deepEqual(
    result.current.recentConversations.map((row) => row.sessionTitle),
    ['Renamed from header', 'session-2'],
  );
  // No refetch was needed for the row to catch up.
  assert.equal(recentConversationsResponse.mock.calls.length, 1);
});

test('rows keep their identity, and an unnamed session keeps its id, when nothing was renamed', async () => {
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Original title', 'session-2': '' })]);
  const rowsBefore = result.current.recentConversations;

  rerender({ projects: [buildProject({ 'session-1': 'Original title', 'session-2': '' })] });

  assert.equal(result.current.recentConversations, rowsBefore);
});

test('a session with a new turn in `projects` moves to the top with its new time, without a refetch', async () => {
  // Opened while session-2 was last active hours before session-1.
  recentConversationsResponse.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        conversations: [
          conversation('session-1', 'Newer', '2026-09-22T09:30:00.000Z'),
          conversation('session-2', 'Older', '2026-09-21T13:00:00.000Z'),
        ],
        total: 2,
        hasMore: false,
      },
    }),
  });
  const before = { 'session-1': '2026-09-22T09:30:00.000Z', 'session-2': '2026-09-21T13:00:00.000Z' };
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Newer', 'session-2': 'Older' }, before)]);

  // A `session_upserted` frame for session-2's turn updates the store.
  rerender({ projects: [buildProject({ 'session-1': 'Newer', 'session-2': 'Older' }, { ...before, 'session-2': '2026-09-22T09:31:00.000Z' })] });

  assert.deepEqual(
    result.current.recentConversations.map((row) => [row.sessionId, row.lastActivity]),
    [['session-2', '2026-09-22T09:31:00.000Z'], ['session-1', '2026-09-22T09:30:00.000Z']],
  );
  assert.equal(recentConversationsResponse.mock.calls.length, 1);
});

test('a session started after the tab opened joins the list, and the total counts it', async () => {
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Original title', 'session-2': '' })]);

  rerender({
    projects: [buildProject(
      { 'session-1': 'Original title', 'session-2': '', 'session-3': '' },
      { 'session-3': '2026-09-22T10:00:00.000Z' },
    )],
  });

  assert.deepEqual(
    result.current.recentConversations.map((row) => [row.sessionId, row.sessionTitle]),
    [['session-3', 'session-3'], ['session-1', 'Original title'], ['session-2', 'session-2']],
  );
  assert.equal(result.current.recentConversationsTotal, 3);
});
