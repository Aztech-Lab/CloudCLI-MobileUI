import { memo, useState } from 'react';

import { createDrawerSlot, MobileDrawerContext } from '@/modules/project-workspace/context/MobileDrawerContext';
import ProjectEffects from '@/modules/project-workspace/controllers/ProjectEffects';
import type { ProjectWorkspaceShellProps } from '@/shared/types';
import ProjectCommandPalette from '@/modules/project-workspace/ProjectCommandPalette';
import ProjectMainRegion from '@/modules/project-workspace/ProjectMainRegion';
import ProjectQuickSettingsRegion from '@/modules/project-workspace/ProjectQuickSettingsRegion';
import ProjectSidebarRegion from '@/modules/project-workspace/ProjectSidebarRegion';

/** Rendered by ProjectWorkspaceRoute to lay out the workspace sidebar, main region and global overlays. */
function ProjectWorkspaceShell({
  isMobile,
  ws,
  sendMessage,
  navigate,
}: ProjectWorkspaceShellProps) {
  // The mobile drawer's handle: its region installs it, the workspace's swipe uses it.
  const [drawer] = useState(createDrawerSlot);
  return (
    <MobileDrawerContext.Provider value={drawer}>
      {/* The shell is fixed, so #root's safe-area padding never reaches it: with
         viewport-fit=cover a phone held sideways would put the transcript under
         the Dynamic Island. It pads by the side insets itself, so its background
         still runs to the screen's edges (index.css leaves its left/right alone). */}
      <div
        data-surface="app-shell"
        className="fixed inset-0 flex bg-background pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
        style={{ bottom: 'var(--keyboard-height, 0px)' }}
      >
        <ProjectEffects navigate={navigate} />
        <ProjectSidebarRegion isMobile={isMobile} />

        <div className="flex min-w-0 flex-1 flex-col">
          <ProjectMainRegion
            isMobile={isMobile}
            ws={ws}
            sendMessage={sendMessage}
            navigate={navigate}
          />
        </div>

        <ProjectCommandPalette />
        {/* Last flex child on purpose: when pinned it docks to the right of the main region. */}
        <ProjectQuickSettingsRegion />
      </div>
    </MobileDrawerContext.Provider>
  );
}

export default memo(ProjectWorkspaceShell);
