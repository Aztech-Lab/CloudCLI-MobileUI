import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';

import { useMobileDrawer } from '@/modules/project-workspace/context/MobileDrawerContext';
import { useProjectSidebarState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { useDrawerHandle } from '@/modules/project-workspace/hooks/useDrawerHandle';
import { useDrawerSwipeToClose } from '@/modules/project-workspace/hooks/useDrawerSwipeToClose';
import { Sidebar } from '@/modules/sidebar';
import { useUiPreferences } from '@/shared/context/UiPreferencesContext';
import {
  SIDEBAR_WIDTH_KEYBOARD_STEP,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  useSidebarWidth,
} from '@/shared/hooks/useSidebarWidth';
import type { ProjectWorkspaceShellProps } from '@/shared/types';

type SidebarWidthControls = {
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  resetSidebarWidth: () => void;
};

// The resize separator's keys: arrows step the width, Home restores the default.
const RESIZE_KEY_ACTIONS = new Map<string, (controls: SidebarWidthControls) => void>([
  ['ArrowLeft', ({ sidebarWidth, setSidebarWidth }) => setSidebarWidth(sidebarWidth - SIDEBAR_WIDTH_KEYBOARD_STEP)],
  ['ArrowRight', ({ sidebarWidth, setSidebarWidth }) => setSidebarWidth(sidebarWidth + SIDEBAR_WIDTH_KEYBOARD_STEP)],
  ['Home', ({ resetSidebarWidth }) => resetSidebarWidth()],
]);

/** Rendered by ProjectWorkspaceShell to host the sidebar module, docked on desktop and as a drawer on mobile. */
function ProjectSidebarRegion({
  isMobile,
}: Pick<ProjectWorkspaceShellProps, 'isMobile'>) {
  const { t } = useTranslation('common');
  const { sidebarOpen, setSidebarOpen, sidebarSharedProps } = useProjectSidebarState();
  const { width: sidebarWidth, setWidth: setSidebarWidth, resetWidth: resetSidebarWidth } = useSidebarWidth();
  // Hide sidebar leaves a 48px icon rail behind, which sizes itself — the stored
  // width and the drag handle only apply while the full sidebar is on screen.
  const { sidebarVisible } = useUiPreferences();
  const isSidebarResizable = !isMobile && sidebarVisible;
  // Drag origin; null while no resize is in progress.
  const resizeOriginRef = useRef<{ pointerX: number; width: number } | null>(null);
  const resizeFrameRef = useRef<number | null>(null);
  const pendingWidthRef = useRef<number>(sidebarWidth);

  // Mobile drawer: it follows the finger both ways. Swipe it (or its dim) left to close,
  // and a tap on the dim closes it too; the workspace's drag to the right pulls it out
  // through the handle installed here (docs/fork/GESTURES.md).
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLButtonElement>(null);
  const drawer = useDrawerHandle(
    { overlay: overlayRef, panel: panelRef, backdrop: backdropRef },
    sidebarOpen,
    setSidebarOpen,
    useMobileDrawer(),
    isMobile,
  );
  useDrawerSwipeToClose({ overlay: overlayRef, backdrop: backdropRef, drawer, open: isMobile && sidebarOpen });

  // Mobile: picking a session, a project or a new session starts the drawer's slide out
  // and paints it before the app switches to what was picked, so the tap answers within a
  // frame; the slide runs on the compositor while the session renders. The picks then run
  // in order, in one task with the drawer's state, so the switch is a single render.
  const drawerSidebarProps = useMemo(() => {
    if (!isMobile) return sidebarSharedProps;
    const slideOutFirst = <Args extends unknown[]>(pick: (...args: Args) => void) => (...args: Args) => {
      drawer.settle(false, () => pick(...args));
    };
    return {
      ...sidebarSharedProps,
      onSessionSelect: slideOutFirst(sidebarSharedProps.onSessionSelect),
      onProjectSelect: slideOutFirst(sidebarSharedProps.onProjectSelect),
      onNewSession: slideOutFirst(sidebarSharedProps.onNewSession),
    };
  }, [drawer, isMobile, sidebarSharedProps]);

  // A mouse click on the dim, or a tap in the frame before the open drawer's touch
  // handling attaches (a tap is otherwise handled by useDrawerSwipeToClose).
  const handleBackdropClick = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    drawer.settle(false);
  }, [drawer]);

  // Sidebar resizing (desktop only). Pointer capture keeps the drag alive when
  // the cursor leaves the 4px handle, and the width is only written to storage
  // once the pointer is released.
  const handleResizeStart = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeOriginRef.current = { pointerX: event.clientX, width: sidebarWidth };
    pendingWidthRef.current = sidebarWidth;
    document.body.style.userSelect = 'none';
  }, [sidebarWidth]);

  const handleResizeMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = resizeOriginRef.current;
    if (!origin) return;

    pendingWidthRef.current = origin.width + (event.clientX - origin.pointerX);
    if (resizeFrameRef.current !== null) return;
    resizeFrameRef.current = window.requestAnimationFrame(() => {
      resizeFrameRef.current = null;
      setSidebarWidth(pendingWidthRef.current, false);
    });
  }, [setSidebarWidth]);

  const handleResizeEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizeOriginRef.current) return;
    resizeOriginRef.current = null;

    if (resizeFrameRef.current !== null) {
      window.cancelAnimationFrame(resizeFrameRef.current);
      resizeFrameRef.current = null;
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.body.style.userSelect = '';
    setSidebarWidth(pendingWidthRef.current);
  }, [setSidebarWidth]);

  const handleResizeKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const action = RESIZE_KEY_ACTIONS.get(event.key);
    if (!action) return;
    event.preventDefault();
    action({ sidebarWidth, setSidebarWidth, resetSidebarWidth });
  }, [resetSidebarWidth, setSidebarWidth, sidebarWidth]);

  // Going mobile or collapsing mid-drag unmounts the separator, so the pointerup
  // that would have ended the drag never arrives: the body stays unselectable, and
  // the live origin would make a plain hover resize the sidebar once it is back.
  useEffect(() => {
    if (isSidebarResizable) return;
    resizeOriginRef.current = null;
    if (resizeFrameRef.current !== null) {
      window.cancelAnimationFrame(resizeFrameRef.current);
      resizeFrameRef.current = null;
    }
    document.body.style.userSelect = '';
  }, [isSidebarResizable]);

  // A drag interrupted by an unmount must not leave the page unselectable.
  useEffect(() => () => {
    if (resizeFrameRef.current !== null) window.cancelAnimationFrame(resizeFrameRef.current);
    document.body.style.userSelect = '';
  }, []);

  if (!isMobile) {
    return (
      <div
        data-surface="sidebar-panel"
        className="relative h-full flex-shrink-0 border-r border-border/50"
        style={isSidebarResizable ? { width: sidebarWidth } : undefined}
      >
        <Sidebar {...sidebarSharedProps} />
        {isSidebarResizable && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('versionUpdate.ariaLabels.resizeSidebar')}
            aria-valuenow={sidebarWidth}
            aria-valuemin={SIDEBAR_WIDTH_MIN}
            aria-valuemax={SIDEBAR_WIDTH_MAX}
            tabIndex={0}
            className="absolute inset-y-0 -right-0.5 z-10 w-1 cursor-col-resize hover:bg-primary/40 focus-visible:bg-primary/60 focus-visible:outline-none"
            onPointerDown={handleResizeStart}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeEnd}
            onPointerCancel={handleResizeEnd}
            onDoubleClick={resetSidebarWidth}
            onKeyDown={handleResizeKeyDown}
          />
        )}
      </div>
    );
  }

  return (
    // Full-bleed: index.css leaves this overlay's left/right alone, the panel pads
    // itself clear of the Dynamic Island, and the backdrop fills the overlay. Its
    // motion lives in index.css, keyed on data-state: the panel slides, the dim fades,
    // and the overlay stays visible until the slide out has finished.
    <div
      ref={overlayRef}
      data-surface="sidebar-overlay"
      data-state={sidebarOpen ? 'open' : 'closed'}
      className="fixed inset-0 z-50 flex"
    >
      <button
        ref={backdropRef}
        data-slot="sidebar-backdrop"
        className="absolute inset-0 bg-background/60 backdrop-blur-sm"
        onClick={handleBackdropClick}
        aria-label={t('versionUpdate.ariaLabels.closeSidebar')}
      />
      <div
        ref={panelRef}
        data-surface="sidebar-drawer"
        className="relative h-full w-[85vw] max-w-sm border-r border-border/40 bg-card pl-[env(safe-area-inset-left)] sm:w-80"
        onClick={(event) => event.stopPropagation()}
        onTouchStart={(event) => event.stopPropagation()}
      >
        <Sidebar {...drawerSidebarProps} />
      </div>
    </div>
  );
}

export default memo(ProjectSidebarRegion);
