/**
 * A v4 UUID: a steered message's id (it becomes the transcript uuid, so it
 * must be a real one) or an upload's correlation id. `crypto.randomUUID` only
 * exists in secure contexts, and the app is often opened over plain http on a
 * LAN address (a phone on the same network), so this falls back to
 * `getRandomValues`.
 */
export const createUuidV4 = (): string => {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
