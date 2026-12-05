import { createContext, useCallback, useContext, useRef } from 'react';
import type { RefCallback } from 'react';

import type { Flight, SendFlights } from '@/modules/chat/utils/sendFlight';

/**
 * [local] The chat view's send flights (utils/sendFlight.ts), provided by
 * ChatInterface around the transcript and the composer. Null outside a live
 * chat (an exported document, a bare render) and while the send animation is off
 * (Settings > MobileUI), where nothing flies.
 */
export const SendFlightContext = createContext<SendFlights | null>(null);

/**
 * A ref for a user bubble: when it mounts, it lands the flight launched for
 * the row stored under `rowId`, if there is one. A ref rather than a layout
 * effect: it runs at the same point of the commit, and the exported document,
 * rendered on the server path, does not warn about it.
 */
export function useSendFlightLanding(rowId: string | undefined): RefCallback<HTMLElement> {
  const flights = useContext(SendFlightContext);
  const flight = useRef<Flight | null>(null);
  return useCallback((bubble: HTMLElement | null) => {
    if (bubble) {
      flight.current = flights && rowId ? flights.land(rowId, bubble) : null;
      return;
    }
    flight.current?.cancel();
    flight.current = null;
  }, [flights, rowId]);
}

/** A ref for the text of something a message can leave from later, named by `key`. */
export function useSendFlightPad(key: string): RefCallback<HTMLElement> {
  const flights = useContext(SendFlightContext);
  return useCallback((element: HTMLElement | null) => flights?.setPad(key, element), [flights, key]);
}
