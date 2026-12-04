import type { Project, RecentConversationListItem } from '@/shared/types';
import { getSessionLastActivity, getSessionProvider } from '@/modules/sidebar/utils/sidebarProjectFormatting';

/**
 * The Conversations feed as the server last sent it: the first pages of every
 * visible session, newest activity first. See docs/fork/SESSION_ACTIVITY.md.
 */
export type RecentConversationsWindow = {
  conversations: RecentConversationListItem[];
  total: number;
  hasMore: boolean;
};

const activityTime = (timestamp: string | null): number => (timestamp ? Date.parse(timestamp) : 0);

/** Newest activity first. The sort is stable, so rows with equal times keep the server's order. */
const newestFirst = (a: RecentConversationListItem, b: RecentConversationListItem): number => (
  activityTime(b.lastActivity) - activityTime(a.lastActivity)
);

/**
 * Every session of the live store as a feed row. Titles are trimmed, the way the
 * server derives `sessionTitle`; an unnamed session has an empty one here.
 */
const liveRowsById = (projects: readonly Project[]): Map<string, RecentConversationListItem> => new Map(
  projects.flatMap((project) => (project.sessions ?? []).map((session) => [session.id, {
    sessionId: session.id,
    provider: getSessionProvider(session),
    projectId: project.projectId,
    projectDisplayName: project.displayName,
    sessionTitle: session.summary?.trim() ?? '',
    lastActivity: getSessionLastActivity(session) || null,
  }] as const)),
);

/**
 * A loaded row brought up to date: the live title when the session has one, and
 * the later of the two activity times (activity only moves forward, so the
 * older one is the stale copy). The row itself when nothing changed.
 */
const mergeLiveRow = (
  row: RecentConversationListItem,
  live: RecentConversationListItem | undefined,
): RecentConversationListItem => {
  if (!live) {
    return row;
  }
  const sessionTitle = live.sessionTitle || row.sessionTitle;
  const lastActivity = activityTime(live.lastActivity) > activityTime(row.lastActivity)
    ? live.lastActivity
    : row.lastActivity;
  return sessionTitle === row.sessionTitle && lastActivity === row.lastActivity
    ? row
    : { ...row, sessionTitle, lastActivity };
};

/**
 * The Conversations list: the server's window kept current by the live session
 * store (`projects`, which every `session_upserted` frame updates).
 *
 * A session with new activity takes its new time and moves to its place, and a
 * session the window lacks joins it when its activity falls inside what the
 * window covers: everything when it holds the whole feed, otherwise the span
 * down to its oldest row (an older session belongs to a page not loaded yet).
 * An empty window covers nothing, since it may simply not have loaded.
 *
 * Returns the window's own array when no row changed, so unrelated store
 * updates do not re-render the list.
 */
export function withLiveSessions(
  feed: RecentConversationsWindow,
  projects: readonly Project[],
): Pick<RecentConversationsWindow, 'conversations' | 'total'> {
  const loaded = feed.conversations;
  const live = liveRowsById(projects);
  const listed = new Set(loaded.map((row) => row.sessionId));
  const oldest = Math.min(...loaded.map((row) => activityTime(row.lastActivity)));
  const coveredFrom = loaded.length === 0 ? Infinity : feed.hasMore ? oldest : -Infinity;

  const joined = [...live.values()]
    .filter((row) => !listed.has(row.sessionId) && activityTime(row.lastActivity) > coveredFrom)
    .map((row) => ({ ...row, sessionTitle: row.sessionTitle || row.sessionId }));
  const conversations = [...loaded.map((row) => mergeLiveRow(row, live.get(row.sessionId))), ...joined]
    .sort(newestFirst);
  const unchanged = joined.length === 0 && conversations.every((row, index) => row === loaded[index]);

  return {
    conversations: unchanged ? loaded : conversations,
    total: feed.total + joined.length,
  };
}
