import type { AppTab, Project } from '@/shared/types';

/**
 * [local] Where the workspace was, remembered per device so a cold launch can go back
 * there (docs/fork/PWA.md). iOS kills a home-screen app in the background and relaunches
 * it at the manifest's start_url, "/", the home screen.
 *
 * Two small localStorage values: the active workspace tab (Chat / Files / Git / Shell /
 * plugin tabs; `activeTab`, the key it has always had) and the open session. localStorage
 * is the trust boundary here: it may be unavailable (private mode, quota) or hold
 * anything, so reads validate and fall back, and writes are best effort.
 */

const ACTIVE_TAB_KEY = 'activeTab';
const LAST_SESSION_KEY = 'workspace-last-session';

const BUILT_IN_TABS: ReadonlySet<string> = new Set(['chat', 'files', 'shell', 'git', 'tasks', 'browser']);

const isAppTab = (value: string): value is AppTab => BUILT_IN_TABS.has(value) || value.startsWith('plugin:');

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Unavailable or full: the next launch simply starts on the home screen / chat tab.
  }
}

/** The remembered workspace tab; chat when none (or an unknown one) is stored. */
export function readRememberedTab(): AppTab {
  const stored = readStorage(ACTIVE_TAB_KEY);
  return stored && isAppTab(stored) ? stored : 'chat';
}

export function rememberTab(tab: AppTab) {
  writeStorage(ACTIVE_TAB_KEY, tab);
}

/** The session open when the app last ran, or null when it was on the home screen. */
export function readRememberedSession(): string | null {
  return readStorage(LAST_SESSION_KEY) || null;
}

export function rememberSession(sessionId: string | null) {
  writeStorage(LAST_SESSION_KEY, sessionId);
}

export type LaunchContext = {
  /** The page loaded at "/" (no session in the URL): a plain launch, not a deep link. */
  launchedAtHome: boolean;
  /** Running as a home-screen app (display-mode standalone), not in a browser tab. */
  standalone: boolean;
};

/**
 * The session a cold launch should reopen, or null to stay where the URL put it. Only a
 * home-screen app launched at "/" goes back, and only to a session the loaded project
 * list still has: a deep link wins, and in a browser tab "/" stays the home screen.
 */
export function resolveLaunchSession(
  { launchedAtHome, standalone }: LaunchContext,
  rememberedSessionId: string | null,
  projects: readonly Project[],
): string | null {
  if (!launchedAtHome || !standalone || !rememberedSessionId) return null;
  const exists = projects.some((project) => (project.sessions ?? []).some((session) => session.id === rememberedSessionId));
  return exists ? rememberedSessionId : null;
}
