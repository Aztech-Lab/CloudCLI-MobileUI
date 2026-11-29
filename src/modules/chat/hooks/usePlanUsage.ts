import { useEffect, useState } from 'react';

import { useWebSocket } from '@/shared/context/WebSocketContext';
import type { PlanUsageSnapshot } from '@/shared/types';

export type PlanUsageState = { usage: PlanUsageSnapshot | null; receivedAt: number };

/**
 * The claude.ai plan's 5-hour window, as the server pushes it (`plan_usage`).
 * Subscribes while mounted and the socket is open: the server answers with
 * the current value at once, and refreshes it only while someone subscribes.
 * A reconnect subscribes again, since the socket it was on is gone.
 *
 * `receivedAt` is when the frame arrived, so a value is judged against the
 * present even when nothing has re-rendered for a while.
 */
export function usePlanUsage(): PlanUsageState {
  const { subscribe, sendMessage, isConnected } = useWebSocket();
  const [state, setState] = useState<PlanUsageState>({ usage: null, receivedAt: 0 });

  useEffect(() => subscribe((event) => {
    if (event.kind === 'plan_usage') {
      setState({ usage: (event.usage ?? null) as PlanUsageSnapshot | null, receivedAt: Date.now() });
    }
  }), [subscribe]);

  useEffect(() => {
    if (!isConnected) {
      return undefined;
    }
    sendMessage({ type: 'plan-usage.subscribe' });
    return () => sendMessage({ type: 'plan-usage.unsubscribe' });
  }, [isConnected, sendMessage]);

  return state;
}
