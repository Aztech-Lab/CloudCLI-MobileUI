/**
 * Tells a live chat socket from a half-open one.
 *
 * After iOS resumes a suspended page, its WebSocket can still report OPEN while
 * the connection under it is gone: nothing arrives, sends vanish, and no close
 * comes for as long as the OS keeps the dead TCP state. The server's heartbeat
 * is a protocol-level ping the page cannot see, so the page asks for itself: it
 * sends `connection.ping`, which the chat gateway answers with a
 * `connection_pong` frame. Any frame counts as an answer, not only the pong.
 */

/** The app-level ping frame the chat gateway answers with `connection_pong`. */
export const CONNECTION_PING_FRAME = JSON.stringify({ type: 'connection.ping' });

/** How long an open socket may stay silent after a ping before it counts as dead. */
export const PONG_TIMEOUT_MS = 3_000;

/** One provider's liveness check: at most one ping in flight. */
export class SocketLiveness {
  private framesHeard = 0;
  private pending: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly timeoutMs = PONG_TIMEOUT_MS) {}

  /** Records that the socket delivered a frame. */
  heard(): void {
    this.framesHeard += 1;
  }

  /**
   * Pings an open socket and calls `onSilent` when no frame at all arrives within
   * the timeout. A check already in flight absorbs this one (a resume fires both
   * pageshow and visibilitychange).
   */
  check(socket: WebSocket, onSilent: () => void): void {
    if (this.pending) return;
    const before = this.framesHeard;
    socket.send(CONNECTION_PING_FRAME);
    this.pending = setTimeout(() => {
      this.pending = null;
      if (this.framesHeard === before) onSilent();
    }, this.timeoutMs);
  }

  /** Drops a check in flight: its socket closed, was replaced, or the page went away. */
  cancel(): void {
    if (this.pending) clearTimeout(this.pending);
    this.pending = null;
  }
}
