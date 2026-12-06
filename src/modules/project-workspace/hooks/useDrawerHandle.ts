import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import type { DrawerHandle, DrawerSlot } from '@/modules/project-workspace/context/MobileDrawerContext';
import { clearDrawerPose, writeDragPose, writeSettlePose } from '@/modules/project-workspace/utils/drawerPose';
import { afterNextPaint } from '@/shared/utils';
import type { DrawerLayers } from '@/modules/project-workspace/utils/drawerPose';

type DrawerParts = {
  overlay: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLElement | null>;
  backdrop: RefObject<HTMLElement | null>;
};

/**
 * [local] The mobile drawer's handle (context/MobileDrawerContext.ts): moves its layers
 * while a finger drags it, either way, and settles it open or closed. Installed into
 * `slot` while `enabled` (the mobile layout), for gestures outside the drawer.
 */
export function useDrawerHandle(
  { overlay, panel, backdrop }: DrawerParts,
  open: boolean,
  setOpen: (open: boolean) => void,
  slot: DrawerSlot,
  enabled: boolean,
): DrawerHandle {
  const latest = useRef({ open, setOpen });
  useLayoutEffect(() => {
    latest.current = { open, setOpen };
  }, [open, setOpen]);
  // Where a settle sent the drawer, from the moment it is let go until the app's state has
  // rendered there; null when the drawer rests where that state says.
  const heading = useRef<boolean | null>(null);

  // Whatever pose a drag or a settle left inline belongs to it; once the drawer has
  // rendered where it was sent, the stylesheet owns it again (an unchanged value, so
  // nothing moves). A render on the way to a later settle (opened, then closed again
  // before the first render) keeps that settle's pose.
  useLayoutEffect(() => {
    if (heading.current !== null && heading.current !== open) return;
    heading.current = null;
    clearDrawerPose({ overlay: overlay.current, panel: panel.current, backdrop: backdrop.current });
  }, [open, overlay, panel, backdrop]);

  // Created once: its functions read the refs when called, never during render.
  const [handle] = useState<DrawerHandle>(() => {
    const layers = (): DrawerLayers => ({ overlay: overlay.current, panel: panel.current, backdrop: backdrop.current });
    // What runs once the slide's first frame is painted: the picks that settled the drawer, then
    // the drawer's own state, all in one task, so React renders them together (a pick closing
    // the drawer and the drawer's state are one render, not two).
    const followUps: Array<() => void> = [];
    let flushScheduled = false;
    const flush = () => {
      flushScheduled = false;
      followUps.splice(0).forEach((run) => run());
      const target = heading.current;
      if (target === null) return;
      // The state is there already (closed and opened again within one frame): no render
      // will hand the pose back, so it is handed back here.
      if (latest.current.open === target) {
        heading.current = null;
        clearDrawerPose(layers());
        return;
      }
      latest.current.setOpen(target);
    };
    const scheduleFlush = () => {
      if (flushScheduled) return;
      flushScheduled = true;
      afterNextPaint(flush);
    };
    return {
      width: () => panel.current?.getBoundingClientRect().width ?? 0,
      follow: (offset, openness) => writeDragPose(layers(), offset, openness),
      settle: (nextOpen, alongside) => {
        if (alongside) {
          followUps.push(alongside);
          scheduleFlush();
        }
        // Already on its way there (the menu button tapped twice, a row's two picks).
        if (heading.current === nextOpen) return;
        // Let go where it rests: back to the stylesheet's pose.
        if (heading.current === null && nextOpen === latest.current.open) {
          clearDrawerPose(layers());
          return;
        }
        // The slide is painted first, then the app's state follows: rendering the drawer's
        // new state (the sidebar, its rows) before that frame would hold the slide's start
        // back by that render, 100 ms and more on a phone. The inline pose already shows
        // the new state, touches included, so the render changes nothing on screen.
        heading.current = nextOpen;
        writeSettlePose(layers(), nextOpen);
        scheduleFlush();
      },
    };
  });

  useEffect(() => (enabled ? slot.install(handle) : undefined), [enabled, handle, slot]);

  return handle;
}
