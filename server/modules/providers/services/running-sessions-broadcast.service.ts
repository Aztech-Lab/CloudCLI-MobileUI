import { broadcastToConnectedClients, connectedClients } from '@/modules/websocket/index.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import type { RunningSessionEntry } from '@/modules/providers/services/sessions.service.js';

/**
 * [local] Pushes the running-sessions list to every connected client when it changes
 * (`kind: 'running_sessions'`, the payload of GET /api/providers/sessions/running), so a phone
 * no longer polls for it: it used to ask every 5 s while visible, 12 requests a minute that each
 * woke its radio, almost always for the same answer.
 *
 * The list is computed here on the same 5 s beat, and only while a client is connected. It
 * includes sessions run under the Claude CLI outside CloudCLI, found by scanning processes, which
 * no event announces; so the server looks, and only a change goes out. A client still reads the
 * list itself when it starts, when it is shown again and when its socket reconnects
 * (SessionProtectionProvider), because a change may have gone out while it could not hear it.
 */

const CHECK_INTERVAL_MS = 5_000;

type RunningSessionsBroadcasterDeps = {
  list: () => Promise<RunningSessionEntry[]>;
  broadcast: (payload: string) => void;
  hasClients: () => boolean;
  intervalMs?: number;
};

/** What a snapshot says runs. `lastSeq` moves with every event of a run, so it is left out. */
const signatureOf = (sessions: RunningSessionEntry[]): string => JSON.stringify(
  sessions
    .map(({ lastSeq: _lastSeq, ...entry }) => entry)
    .sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
);

export function createRunningSessionsBroadcaster({
  list,
  broadcast,
  hasClients,
  intervalMs = CHECK_INTERVAL_MS,
}: RunningSessionsBroadcasterDeps) {
  let lastSignature: string | null = null;
  let checking = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const check = async (): Promise<void> => {
    if (checking) return;
    if (!hasClients()) {
      // Nobody heard the last snapshot change from here on; the next client reads its own.
      lastSignature = null;
      return;
    }
    checking = true;
    try {
      const sessions = await list();
      const signature = signatureOf(sessions);
      if (signature !== lastSignature) {
        lastSignature = signature;
        broadcast(JSON.stringify({ kind: 'running_sessions', sessions, timestamp: new Date().toISOString() }));
      }
    } finally {
      checking = false;
    }
  };

  return {
    check,
    start(): void {
      // The list reads the process table (sessions under the Claude CLI): a failed read waits
      // for the next beat instead of taking the server down.
      timer ??= setInterval(() => {
        check().catch((error: unknown) => {
          console.warn('[running-sessions] could not read the running sessions:', error instanceof Error ? error.message : error);
        });
      }, intervalMs);
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export const runningSessionsBroadcaster = createRunningSessionsBroadcaster({
  list: () => sessionsService.listRunningSessions(),
  broadcast: (payload) => broadcastToConnectedClients(payload),
  hasClients: () => connectedClients.size > 0,
});
