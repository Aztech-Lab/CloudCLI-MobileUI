# Session activity in the sidebar

What time a sidebar row shows, what order the rows take, and how both stay current while a
session runs.

## One time per session

A session's **last activity** is the server's `sessions.updated_at`: the watcher sets it from the
transcript when the file changes, and every reader sends it as `lastActivity`. The client reads it
through one accessor, `getSessionLastActivity` (`src/modules/sidebar/utils/sidebarProjectFormatting.ts`),
which falls back to the creation time for a session not yet indexed. Every list shows that time on
a row and sorts its rows by the same time, so a row's age and its place can never disagree.

## One live store

`projects` (`useProjectsState`) is the client's live session store. Every `session_upserted` frame
(one per session whose transcript changed, from `session-upsert-broadcast.service.ts`) upserts the
session into it with its new `lastActivity`; renames, restores and deletes land there too. The
Projects tab renders it directly.

The Conversations tab is a separate feed, `GET /api/providers/sessions/recent`, paged across all
projects and fetched when the tab opens. On its own it is a snapshot: before this note it kept the
age and the place each session had when the tab opened, so a session in use showed "20hr" and
stayed far down the list until the tab was opened again.

## The Conversations list is a view

`withLiveSessions` (`src/modules/sidebar/utils/recentConversations.ts`) derives the list from the
fetched window and the live store, in `useSidebarController`:

- **Rows the window has** take the store's title when the session has one, and the later of the two
  activity times. Activity only moves forward, so the older time is always the stale copy.
- **Sessions the window lacks** join it when their activity falls inside the span the window covers:
  everything when it holds the whole feed, otherwise down to its oldest row. An older session
  belongs to a page not loaded yet. An empty window covers nothing, since it may not have loaded.
- **Order** is newest activity first, a stable sort, so equal times keep the server's order.
- The window's own array comes back when nothing changed, so an unrelated store update does not
  re-render the list.

The fetched window itself is left as the server sent it, so loading the next page still asks for
the right offset; a session that moved to the top in between comes back as a duplicate, which the
append already drops.

No polling: the list moves when the store moves, and the store moves on the server's frames.

## Tests

- `src/modules/sidebar/tests/recentConversationsLive.test.ts`: the merge rules.
- `src/modules/sidebar/tests/recentConversationLiveSync.dom.test.ts`: the controller folds store
  changes into the open list without a refetch.
- `npm run smoke`, step "conversations: a session with a new turn moves to the top": a turn written
  to an older session's transcript moves its row to the top with age `<1m` while the list is open,
  and again after a reload.
