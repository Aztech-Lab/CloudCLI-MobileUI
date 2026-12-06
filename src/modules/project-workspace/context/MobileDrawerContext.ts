import { createContext, useContext } from 'react';

/**
 * [local] What a gesture outside the mobile drawer needs to move it (docs/fork/GESTURES.md):
 * the workspace's drag to the right pulls the drawer out with the finger. The drawer's
 * region owns the elements and installs the handle into the slot the shell shares.
 */
export type DrawerHandle = {
  /** The panel's width, px. */
  width: () => number;
  /** The finger holds the drawer `offset` px from open, the dim at `openness` (1 to 0). */
  follow: (offset: number, openness: number) => void;
  /**
   * The finger lets go: the drawer slides to `open` from where it was left, and the app's
   * drawer state follows when that differs from it. `alongside` (a pick that made the drawer
   * close) runs after the slide's first frame, in the same task as that state, so both render
   * at once.
   */
  settle: (open: boolean, alongside?: () => void) => void;
};

export type DrawerSlot = {
  /** The installed handle; null on the desktop layout, or before the drawer mounts. */
  get: () => DrawerHandle | null;
  /** Installs the drawer's handle; returns the function that removes it. */
  install: (handle: DrawerHandle) => () => void;
};

export function createDrawerSlot(): DrawerSlot {
  let installed: DrawerHandle | null = null;
  return {
    get: () => installed,
    install: (handle) => {
      installed = handle;
      return () => {
        if (installed === handle) installed = null;
      };
    },
  };
}

export const MobileDrawerContext = createContext<DrawerSlot | null>(null);

export function useMobileDrawer(): DrawerSlot {
  const drawer = useContext(MobileDrawerContext);
  if (!drawer) throw new Error('useMobileDrawer must be used inside ProjectWorkspaceShell');
  return drawer;
}
