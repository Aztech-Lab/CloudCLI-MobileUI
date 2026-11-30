import { useEffect, useState } from 'react';

import { useWebSocket } from '@/shared/context/WebSocketContext';
import type { PlanUsageSnapshot } from '@/shared/types';
import type { PlanUsageProvider } from '@/modules/chat/utils/planUsage';

export type PlanUsageState = { usage: PlanUsageSnapshot | null; receivedAt: number };

const NOTHING_YET: PlanUsageState = { usage: null, receivedAt: 0 };

/**
 * One provider's plan usage (the 5-hour window), as the server pushes it
 * (`plan_usage` frames naming that provider). Subscribes to that provider
 * while mounted and the socket is open: the server answers with the current
 * value at once, and refreshes it only while someone subscribes. A reconnect
 * subscribes again, since the socket it was on is gone; a change of provider
 * moves the subscription and forgets the other provider's value.
 *
 * `receivedAt` is when the frame arrived, so a value is judged against the
 * present even when nothing has re-rendered for a while.
 */
export function usePlanUsage(provider: PlanUsageProvider): PlanUsageState {
  const { subscribe, sendMessage, isConnected } = useWebSocket();
  const [state, setState] = useState<PlanUsageState & { provider: PlanUsageProvider }>({ provider, ...NOTHING_YET });

  useEffect(() => subscribe((event) => {
    if (event.kind === 'plan_usage' && event.provider === provider) {
      setState({ provider, usage: (event.usage ?? null) as PlanUsageSnapshot | null, receivedAt: Date.now() });
    }
  }), [subscribe, provider]);

  useEffect(() => {
    if (!isConnected) {
      return undefined;
    }
    sendMessage({ type: 'plan-usage.subscribe', provider });
    return () => sendMessage({ type: 'plan-usage.unsubscribe', provider });
  }, [isConnected, sendMessage, provider]);

  return state.provider === provider ? state : NOTHING_YET;
}
