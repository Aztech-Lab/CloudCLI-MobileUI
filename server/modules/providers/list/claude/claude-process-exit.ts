/**
 * [local] When one Claude CLI process has really exited, and making sure it
 * does once it has been let go. See "One process per session" in
 * docs/fork/BACKGROUND_WORK.md.
 *
 * The exit is the child process's own: the SDK's message stream ends as soon
 * as `close()` is called, while the child may live several seconds longer, so
 * the end of the stream proves nothing for a process that was spawned. The SDK
 * reports the spawn and the exit through two options it calls but does not
 * type (`onProcessSpawned`, `onProcessExit`; claude-process-exit.test.ts pins
 * them against the real SDK). A process whose spawn was never reported (the
 * SDK failed before spawning, or a scripted query in a test) has exited once
 * its stream has ended.
 */

/** How long a process may live on after it was let go (stdin closed) before it is closed. */
export const EXIT_GRACE_MS = 10 * 1000;

/**
 * How long `close()` may take: the SDK sends SIGTERM 2 s after it and SIGKILL
 * 5 s after that. Plus a margin for the exit event to arrive.
 */
const CLOSE_WINDOW_MS = 10 * 1000;

/** The longest a process that was let go can take to exit, watchdog included. */
export const EXIT_WINDOW_MS = EXIT_GRACE_MS + CLOSE_WINDOW_MS;

/** The SDK options through which the child's spawn and exit are reported. */
export type ProcessExitHooks = {
  onProcessSpawned(pid: number): void;
  onProcessExit(): void;
};

export class ProcessExit {
  /** Settles once the process has exited, or is known never to have run. */
  readonly exited: Promise<void>;
  private settled = false;
  private spawned = false;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private readonly settle: () => void;

  constructor() {
    let resolve!: () => void;
    this.exited = new Promise<void>((done) => { resolve = done; });
    this.settle = () => {
      if (this.settled) {
        return;
      }
      this.settled = true;
      this.disarm();
      resolve();
    };
  }

  get hasExited(): boolean {
    return this.settled;
  }

  hooks(): ProcessExitHooks {
    return {
      onProcessSpawned: () => { this.spawned = true; },
      onProcessExit: this.settle,
    };
  }

  /** The query's message stream has ended: a process never spawned has nothing left to exit. */
  streamEnded(): void {
    if (!this.spawned) {
      this.settle();
    }
  }

  /**
   * The process has been let go: unless it exits on its own within the grace,
   * `close` ends it. A CLI outlives its stdin only for background work we
   * decided to let go of, which would otherwise run on as an orphan.
   */
  closeAfterGrace(close: () => void, graceMs = EXIT_GRACE_MS): void {
    if (this.settled || this.watchdog) {
      return;
    }
    this.watchdog = setTimeout(() => {
      this.watchdog = null;
      console.warn('[Claude SDK] A Claude process that was let go is still running; closing it.');
      close();
    }, graceMs);
  }

  /** Resolves whether the process exited within `ms`. */
  within(ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
    return Promise.race([this.exited.then(() => true), timeout]).finally(() => clearTimeout(timer));
  }

  /** No watchdog may fire once the process is gone. */
  private disarm(): void {
    if (this.watchdog) {
      clearTimeout(this.watchdog);
      this.watchdog = null;
    }
  }
}
