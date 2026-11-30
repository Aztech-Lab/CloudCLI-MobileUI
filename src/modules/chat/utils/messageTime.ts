import type { NormalizedMessage } from '@/shared/types';

// Store records are immutable, so a record's time is parsed once. The merge sorts the
// whole transcript by time on every live row, and parsing in the comparator was the
// largest cost of a row arriving in a long session.
const parsedTimes = new WeakMap<NormalizedMessage, number | null>();

/** A record's timestamp in epoch ms, or null when it does not parse. */
export function readMessageTime(message: NormalizedMessage): number | null {
  const cached = parsedTimes.get(message);
  if (cached !== undefined) return cached;
  const time = Date.parse(message.timestamp);
  const result = Number.isFinite(time) ? time : null;
  parsedTimes.set(message, result);
  return result;
}
