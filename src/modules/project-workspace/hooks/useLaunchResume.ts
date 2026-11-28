import { useEffect, useRef, useState } from 'react';
import type { NavigateFunction } from 'react-router-dom';

import {
  readRememberedSession,
  rememberSession,
  resolveLaunchSession,
} from '@/modules/project-workspace/utils/workspaceResume';
import type { LaunchContext } from '@/modules/project-workspace/utils/workspaceResume';
import { getIsPWA } from '@/shared/hooks/useDeviceSettings';
import type { Project } from '@/shared/types';

type UseLaunchResumeArgs = {
  sessionId?: string;
  projects: readonly Project[];
  isLoadingProjects: boolean;
  navigate: NavigateFunction;
};

/**
 * [local] Remembers the open session, and on a cold launch of the home-screen app at "/"
 * reopens it once the project list has loaded (utils/workspaceResume.ts). The tab needs
 * nothing here: useProjectsState already starts on the remembered one. The transcript
 * opens at the bottom, as it does for any session opened from the list.
 */
export function useLaunchResume({ sessionId, projects, isLoadingProjects, navigate }: UseLaunchResumeArgs) {
  // How this page load began: read on the first render, before any navigation.
  const [launch] = useState<LaunchContext>(() => ({ launchedAtHome: sessionId === undefined, standalone: getIsPWA() }));
  const decidedRef = useRef(false);

  useEffect(() => {
    if (decidedRef.current || isLoadingProjects) return;
    decidedRef.current = true;
    // The user already opened something while the list was loading: leave it.
    if (sessionId !== undefined) return;
    const target = resolveLaunchSession(launch, readRememberedSession(), projects);
    if (target) navigate(`/session/${target}`, { replace: true });
  }, [isLoadingProjects, launch, navigate, projects, sessionId]);

  // Opening a session remembers it; leaving one for the home screen (New session, a
  // deleted session, a project picked) forgets it. A page that starts at "/" writes
  // nothing, so a launch never erases what it is about to restore.
  const previousSessionIdRef = useRef(sessionId);
  useEffect(() => {
    const previous = previousSessionIdRef.current;
    previousSessionIdRef.current = sessionId;
    if (sessionId) rememberSession(sessionId);
    else if (previous) rememberSession(null);
  }, [sessionId]);
}
