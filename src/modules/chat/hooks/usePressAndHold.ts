import { useCallback, useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';

/** Long enough not to catch a slow tap, short enough to feel like iOS's own long-press. */
export const HOLD_MS = 450;

type PressAndHoldOptions = {
  /** A press released before the hold time; also Enter or Space on the focused control. */
  onTap: () => void;
  /** A press held for the hold time, or a right-click / context-menu key / Android long-press menu. */
  onHold: () => void;
  holdMs?: number;
};

/**
 * [local] Tells a tap from a press-and-hold on one control, for touch, pen and
 * mouse alike. Returns the event props to spread on the control.
 *
 * The hold fires while the finger is still down, so the menu it opens is there
 * when the finger lifts; the click that ends that press is swallowed so it does
 * not also count as a tap. A click from the keyboard (`detail === 0`) is always
 * a tap. The control should also suppress the iOS callout and text selection
 * (`-webkit-touch-callout: none; user-select: none`), or a hold selects text.
 */
export function usePressAndHold({ onTap, onHold, holdMs = HOLD_MS }: PressAndHoldOptions) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heldRef = useRef(false);

  const cancelTimer = useCallback(() => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  useEffect(() => cancelTimer, [cancelTimer]);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    heldRef.current = false;
    cancelTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      heldRef.current = true;
      onHold();
    }, holdMs);
  };

  const onClick = (event: MouseEvent<HTMLElement>) => {
    const endsHold = heldRef.current && event.detail !== 0;
    heldRef.current = false;
    if (!endsHold) onTap();
  };

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    cancelTimer();
    onHold();
  };

  return {
    onPointerDown,
    onPointerUp: cancelTimer,
    onPointerCancel: cancelTimer,
    onPointerLeave: cancelTimer,
    onClick,
    onContextMenu,
  };
}
