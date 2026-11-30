import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  readRememberedSession,
  readRememberedTab,
  rememberSession,
  rememberTab,
  resolveLaunchSession,
} from '@/modules/project-workspace/utils/workspaceResume';
import type { Project } from '@/shared/types';

/**
 * [local] A cold launch of the home-screen app goes back to the session it was on
 * (docs/fork/PWA.md): only at "/", only in standalone display mode, only to a
 * session the loaded list still has.
 */

const projectsResponse = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    projects: () => projectsResponse(),
    projectTaskmaster: () => Promise.resolve({ ok: false }),
    sessionDetails: () => Promise.resolve({ ok: false }),
    projectSessions: () => Promise.resolve({ ok: false }),
  },
}));

const project = (id: string, sessionIds: string[]): Project => ({
  projectId: id,
  path: `/${id}`,
  fullPath: `/${id}`,
  displayName: id,
  isStarred: false,
  sessions: sessionIds.map((sessionId) => ({ id: sessionId, summary: sessionId, __provider: 'claude' })),
  sessionMeta: { hasMore: false, total: sessionIds.length },
});

const PROJECTS = [project('alpha', ['s-1', 's-2']), project('beta', ['s-3'])];
const HOME_APP = { launchedAtHome: true, standalone: true };

describe('resolveLaunchSession', () => {
  it('reopens the remembered session when the home-screen app launches at "/"', () => {
    expect(resolveLaunchSession(HOME_APP, 's-3', PROJECTS)).toBe('s-3');
  });

  it('leaves a deep link where it points', () => {
    expect(resolveLaunchSession({ ...HOME_APP, launchedAtHome: false }, 's-3', PROJECTS)).toBeNull();
  });

  it('keeps "/" the home screen in a browser tab', () => {
    expect(resolveLaunchSession({ ...HOME_APP, standalone: false }, 's-3', PROJECTS)).toBeNull();
  });

  it('stays home when the session is gone, or none was open', () => {
    expect(resolveLaunchSession(HOME_APP, 's-deleted', PROJECTS)).toBeNull();
    expect(resolveLaunchSession(HOME_APP, null, PROJECTS)).toBeNull();
    expect(resolveLaunchSession(HOME_APP, 's-1', [])).toBeNull();
  });
});

describe('remembered tab and session', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips the tab, and reads anything unknown as chat', () => {
    expect(readRememberedTab()).toBe('chat');
    rememberTab('git');
    expect(readRememberedTab()).toBe('git');
    rememberTab('plugin:notes');
    expect(readRememberedTab()).toBe('plugin:notes');
    localStorage.setItem('activeTab', 'bogus');
    expect(readRememberedTab()).toBe('chat');
  });

  it('round-trips the session and forgets it', () => {
    rememberSession('s-1');
    expect(readRememberedSession()).toBe('s-1');
    rememberSession(null);
    expect(readRememberedSession()).toBeNull();
  });

  it('falls back to the defaults when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => rememberSession('s-1')).not.toThrow();
    expect(readRememberedSession()).toBeNull();
    expect(readRememberedTab()).toBe('chat');
  });
});

describe('cold launch through useProjectsState', () => {
  const originalMatchMedia = window.matchMedia;

  const setStandalone = (standalone: boolean) => {
    window.matchMedia = ((query: string) => ({
      matches: standalone && query === '(display-mode: standalone)',
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  };

  const renderWorkspace = async (initialSessionId?: string) => {
    const { useProjectsState } = await import('@/modules/project-workspace/hooks/useProjectsState');
    const navigate = vi.fn();
    const view = renderHook(
      ({ sessionId }: { sessionId?: string }) => useProjectsState({
        sessionId,
        navigate,
        subscribe: () => () => {},
        isMobile: true,
        isSessionProcessing: () => false,
      }),
      { initialProps: { sessionId: initialSessionId } },
    );
    await waitFor(() => expect(view.result.current.isLoadingProjects).toBe(false));
    return { ...view, navigate };
  };

  beforeEach(() => {
    localStorage.clear();
    projectsResponse.mockReset();
    projectsResponse.mockResolvedValue({ ok: true, json: async () => PROJECTS });
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    vi.resetModules();
  });

  it('opens the remembered session on the remembered tab', async () => {
    setStandalone(true);
    rememberSession('s-3');
    rememberTab('files');
    const { result, navigate } = await renderWorkspace();
    expect(navigate).toHaveBeenCalledWith('/session/s-3', { replace: true });
    expect(result.current.activeTab).toBe('files');
  });

  it('does not move a deep link, a browser tab or a launch whose session is gone', async () => {
    setStandalone(true);
    rememberSession('s-3');
    const deepLink = await renderWorkspace('s-1');
    expect(deepLink.navigate).not.toHaveBeenCalledWith('/session/s-3', expect.anything());
    deepLink.unmount();

    setStandalone(false);
    rememberSession('s-3');
    const browserTab = await renderWorkspace();
    expect(browserTab.navigate).not.toHaveBeenCalled();
    browserTab.unmount();

    setStandalone(true);
    rememberSession('s-deleted');
    const gone = await renderWorkspace();
    expect(gone.navigate).not.toHaveBeenCalled();
  });

  it('remembers the open session, forgets it on going home, and a launch at "/" erases nothing', async () => {
    setStandalone(false);
    rememberSession('s-2');
    const { rerender } = await renderWorkspace();
    expect(readRememberedSession()).toBe('s-2');

    rerender({ sessionId: 's-1' });
    expect(readRememberedSession()).toBe('s-1');

    rerender({ sessionId: undefined });
    expect(readRememberedSession()).toBeNull();
  });
});
