/**
 * [local] The first page of the session a launch opens, requested as soon as the app's code has
 * run, instead of after the launch's chain of reads (auth status, user, projects, the session)
 * and the workspace's first render (docs/fork/LAUNCH.md, "The open session's first page").
 *
 * `main.tsx` calls `prefetchLaunchHistoryPage()` once; the session store's first history read
 * calls `takeLaunchHistoryPage(sessionId, page)`, which hands over the response when it is for the
 * same session and page and recent, and otherwise discards it. Either way the prefetch is
 * used at most once: the first history read ends the launch.
 *
 * The prefetch sends the stored token but does not act on the answer's auth headers: the launch's
 * own status check decides what a rejected token means (a fresh install must land on the setup
 * form, not on "session expired"). A failed or refused prefetch is simply not used.
 */
import { authorizationHeaders, sessionMessagesUrl } from '@/shared/api';
import { hasUsableStoredAuthToken } from '@/shared/authToken';
import { SESSION_MESSAGES_PAGE_SIZE } from '@/modules/chat/utils/sessionMessagePagination';

/** The app's route for an open session (App.tsx). */
const SESSION_ROUTE = /^\/session\/([^/]+)\/?$/;

/** Past this the page is too old to stand for the session; the store reads it afresh. */
export const LAUNCH_PAGE_MAX_AGE_MS = 15_000;

const LAUNCH_PAGE_TIMEOUT_MS = 30_000;

export type LaunchHistoryPage = {
  /** When the request went out: the page shows the session as of then. */
  requestedAt: number;
  response: Response;
};

type PageRequest = { limit?: number | null; offset?: number };

type Prefetch = {
  sessionId: string;
  requestedAt: number;
  response: Promise<Response | null>;
};

let prefetch: Prefetch | null = null;

/** Requests the first page of the session in `pathname`, when there is one and a usable token. */
export function prefetchLaunchHistoryPage(pathname: string = window.location.pathname, now: number = Date.now()): void {
  const match = SESSION_ROUTE.exec(pathname);
  if (!match || !hasUsableStoredAuthToken()) {
    return;
  }
  const sessionId = decodeURIComponent(match[1]);
  prefetch = {
    sessionId,
    requestedAt: now,
    response: fetch(sessionMessagesUrl(sessionId, { limit: SESSION_MESSAGES_PAGE_SIZE, offset: 0 }), {
      cache: 'no-store',
      headers: authorizationHeaders(),
      signal: AbortSignal.timeout(LAUNCH_PAGE_TIMEOUT_MS),
    }).then((response) => (response.ok ? response : null), () => null),
  };
}

/**
 * The launch's page when `page` of `sessionId` is the one it read (the first), or null: none was
 * requested, it is for another session or page, it is older than LAUNCH_PAGE_MAX_AGE_MS, or it
 * failed. Ends the prefetch in every case.
 */
export async function takeLaunchHistoryPage(
  sessionId: string,
  { limit, offset = 0 }: PageRequest,
  now: number = Date.now(),
): Promise<LaunchHistoryPage | null> {
  const taken = prefetch;
  prefetch = null;
  if (
    !taken
    || taken.sessionId !== sessionId
    || limit !== SESSION_MESSAGES_PAGE_SIZE
    || offset !== 0
    || now - taken.requestedAt > LAUNCH_PAGE_MAX_AGE_MS
  ) {
    return null;
  }
  const response = await taken.response;
  return response && { requestedAt: taken.requestedAt, response };
}
