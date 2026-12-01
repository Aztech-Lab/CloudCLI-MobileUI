/**
 * [local] The composer's attachment uploads: each attached file uploads as
 * soon as it is attached, so a send usually finds it done. A stalled request is
 * detected, retried once and then reported, so a send waiting on it always
 * ends. Design and the reasoning behind every number: docs/fork/ATTACHMENT_UPLOADS.md.
 *
 * Framework-free: the transport (the network) and the preparation step (the
 * downscale) are injected, React binds through `subscribe`/`stateOf`.
 */

export type AttachmentUploadFailure = 'stalled' | 'network' | 'server' | 'error';

export type AttachmentUploadState =
  /** `progress` is null while the file waits for a slot or is being prepared. */
  | { readonly status: 'uploading'; readonly progress: number | null }
  | { readonly status: 'uploaded'; readonly descriptor: unknown }
  /** `detail` is the server's readable reason, when it gave one. */
  | { readonly status: 'failed'; readonly reason: AttachmentUploadFailure; readonly detail: string | null };

/** What one request ended with. A transport resolves with it and never rejects. */
export type UploadOutcome =
  | { readonly kind: 'uploaded'; readonly descriptor: unknown }
  | {
    readonly kind: 'rejected';
    readonly reason: 'network' | 'server';
    /** A connection drop or a 5xx may pass on a fresh request; a 4xx will not. */
    readonly retryable: boolean;
    readonly detail: string | null;
  }
  /** The request was aborted through its signal. */
  | { readonly kind: 'aborted' };

export type UploadRequest = {
  readonly body: File;
  readonly signal: AbortSignal;
  /** Bytes of the request body handed to the network so far. */
  readonly onProgress: (loaded: number, total: number) => void;
};

export type AttachmentTransport = (request: UploadRequest) => Promise<UploadOutcome>;

/** Turns an attached file into the file to send (a large photo becomes a smaller one). Never rejects. */
export type PrepareAttachment = (file: File) => Promise<File>;

export type UploadPolicy = {
  /** An attempt with no progress for this long is aborted as stalled. */
  readonly stallMs: number;
  /**
   * Once every byte is handed to the socket, the response may wait on bytes
   * still in its buffer: the window grows by the body's size at this rate.
   */
  readonly floorBytesPerSecond: number;
  /** Attempts per upload: the first and one automatic retry. */
  readonly attempts: number;
  /** Uploads running at once; browsers queue requests past six per host without progress. */
  readonly concurrency: number;
};

export const UPLOAD_POLICY: UploadPolicy = {
  stallMs: 20_000,
  floorBytesPerSecond: 32 * 1024,
  attempts: 2,
  concurrency: 2,
};

type AttemptResult =
  | Extract<UploadOutcome, { kind: 'uploaded' }>
  | { readonly kind: 'failed'; readonly reason: AttachmentUploadFailure; readonly retryable: boolean; readonly detail: string | null };

type Uploaded = Extract<AttachmentUploadState, { status: 'uploaded' }>;

/**
 * Only the watchdog aborts a current attempt: a restart or a removal makes it
 * no longer current, and the run stops before it reads the result.
 */
const toAttemptResult = (outcome: UploadOutcome, stalled: boolean): AttemptResult => {
  switch (outcome.kind) {
    case 'uploaded':
      return outcome;
    case 'rejected':
      return { kind: 'failed', reason: outcome.reason, retryable: outcome.retryable, detail: outcome.detail };
    case 'aborted':
      return { kind: 'failed', reason: stalled ? 'stalled' : 'network', retryable: true, detail: null };
  }
};

/** An unfinished upload: uploading or failed. Finished ones live in `uploaded`. */
type Entry = {
  readonly file: File;
  state: AttachmentUploadState;
  /** Bumped by every start and by the cancel; a run that is no longer current stops touching the entry. */
  run: number;
  /** The request in flight, if any. */
  inFlight: AbortController | null;
  /** The prepared file, made once and reused by every attempt. */
  prepared: Promise<File> | null;
};

const WAITING: AttachmentUploadState = { status: 'uploading', progress: null };

/** A counting semaphore: at most `size` holders at a time, the rest wait in order. */
class Slots {
  private free: number;
  private readonly waiting: Array<() => void> = [];

  constructor(size: number) {
    this.free = size;
  }

  acquire(): Promise<void> {
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  release(): void {
    const next = this.waiting.shift();
    if (next) {
      next();
    } else {
      this.free += 1;
    }
  }
}

/** Used by useComposerAttachments: one store per composer. */
export class AttachmentUploads {
  /** Unfinished uploads, keyed by the attached file. */
  private readonly entries = new Map<File, Entry>();
  /**
   * Finished uploads. Weak, so a file that leaves the composer and comes back
   * (a withdrawn steer, a refused send) reuses its descriptor, and the record
   * goes when the file does.
   */
  private readonly uploaded = new WeakMap<File, AttachmentUploadState>();
  private readonly listeners = new Set<() => void>();
  private readonly slots: Slots;

  constructor(
    private readonly transport: AttachmentTransport,
    private readonly prepare: PrepareAttachment,
    private readonly policy: UploadPolicy = UPLOAD_POLICY,
  ) {
    this.slots = new Slots(policy.concurrency);
  }

  /** For useSyncExternalStore; an arrow so it can be passed unbound. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The file's upload state; null for a file this store has not seen. Stable until it changes. */
  stateOf(file: File): AttachmentUploadState | null {
    return this.entries.get(file)?.state ?? this.uploaded.get(file) ?? null;
  }

  allUploaded(files: readonly File[]): boolean {
    return files.every((file) => this.stateOf(file)?.status === 'uploaded');
  }

  /**
   * Overall progress of these files, 0..1, each file weighing the same; null
   * while none has started sending. Rounded, so a snapshot stays stable.
   */
  progressOf(files: readonly File[]): number | null {
    const shares = files.map((file) => {
      const state = this.stateOf(file);
      return state?.status === 'uploaded' ? 1 : state?.status === 'uploading' ? state.progress : 0;
    });
    if (shares.every((share) => share === null || share === 0)) {
      return null;
    }
    const total = shares.reduce<number>((sum, share) => sum + (share ?? 0), 0);
    return Math.round((total / files.length) * 100) / 100;
  }

  /** The state of the first failed upload among these files, or null. */
  firstFailure(files: readonly File[]): AttachmentUploadState | null {
    return files.map((file) => this.stateOf(file)).find((state) => state?.status === 'failed') ?? null;
  }

  failureCount(files: readonly File[]): number {
    return files.filter((file) => this.stateOf(file)?.status === 'failed').length;
  }

  /**
   * Mirrors the composer's attachment list: starts every new file, and aborts
   * and forgets every unfinished upload whose file left the list.
   */
  sync(files: readonly File[]): void {
    const attached = new Set(files);
    [...this.entries.values()]
      .filter((entry) => !attached.has(entry.file))
      .forEach((entry) => this.cancel(entry));
    files.forEach((file) => this.ensure(file));
  }

  /** Tap-to-retry on a failed attachment: a fresh start with a fresh retry. */
  retry(file: File): void {
    const entry = this.entries.get(file);
    if (entry?.state.status === 'failed') {
      this.start(entry);
    }
  }

  /**
   * The app came back from the background, where iOS froze its sockets: every
   * request in flight is probably dead, so each restarts on a fresh request.
   * Not counted as a failed attempt.
   */
  restartInFlight(): void {
    [...this.entries.values()]
      .filter((entry) => entry.inFlight)
      .forEach((entry) => this.start(entry));
  }

  /**
   * The descriptors of these files, in order, once all are uploaded; null as
   * soon as one fails or is removed (its chip says why). A failed upload is
   * restarted first: tapping send means "send it". Never rejects, and always
   * settles, since every attempt ends within the stall window.
   */
  whenUploaded(files: readonly File[]): Promise<unknown[] | null> {
    files.forEach((file) => {
      this.ensure(file);
      this.retry(file);
    });
    return new Promise((resolve) => {
      const settle = () => {
        const states = files.map((file) => this.stateOf(file));
        const uploaded = states.filter((state): state is Uploaded => state?.status === 'uploaded');
        const lost = states.some((state) => state === null || state.status === 'failed');
        if (lost || uploaded.length === files.length) {
          unsubscribe();
          resolve(lost ? null : uploaded.map((state) => state.descriptor));
        }
      };
      const unsubscribe = this.subscribe(settle);
      settle();
    });
  }

  private ensure(file: File): void {
    if (this.entries.has(file) || this.uploaded.has(file)) {
      return;
    }
    const entry: Entry = { file, state: WAITING, run: 0, inFlight: null, prepared: null };
    this.entries.set(file, entry);
    this.start(entry);
  }

  private cancel(entry: Entry): void {
    this.entries.delete(entry.file);
    entry.run += 1;
    entry.inFlight?.abort();
    this.emit();
  }

  private start(entry: Entry): void {
    entry.run += 1;
    entry.inFlight?.abort();
    entry.inFlight = null;
    this.update(entry, WAITING);
    const run = entry.run;
    const isCurrent = () => entry.run === run && this.entries.get(entry.file) === entry;
    // The run is detached, so it needs a terminal handler: a bug in preparing
    // or sending must still end in a visible failure, never in a send that
    // waits forever.
    void this.run(entry, isCurrent).catch((error: unknown) => {
      console.error('[attachments] upload run failed', error);
      if (isCurrent()) {
        this.update(entry, { status: 'failed', reason: 'error', detail: null });
      }
    });
  }

  private async run(entry: Entry, isCurrent: () => boolean): Promise<void> {
    await this.slots.acquire();
    try {
      for (let attempt = 1; isCurrent(); attempt += 1) {
        entry.prepared ??= this.prepare(entry.file);
        const body = await entry.prepared;
        if (!isCurrent()) {
          return;
        }
        const result = await this.attempt(entry, body, isCurrent);
        // Restarted or removed meanwhile: the newer run owns the entry.
        if (!isCurrent()) {
          return;
        }
        if (result.kind === 'uploaded') {
          this.entries.delete(entry.file);
          this.uploaded.set(entry.file, { status: 'uploaded', descriptor: result.descriptor });
          this.emit();
          return;
        }
        if (!result.retryable || attempt >= this.policy.attempts) {
          this.update(entry, { status: 'failed', reason: result.reason, detail: result.detail });
          return;
        }
        this.update(entry, WAITING);
      }
    } finally {
      this.slots.release();
    }
  }

  /** One request, aborted when it makes no progress within the stall window. */
  private async attempt(entry: Entry, body: File, isCurrent: () => boolean): Promise<AttemptResult> {
    const { stallMs, floorBytesPerSecond } = this.policy;
    const controller = new AbortController();
    entry.inFlight = controller;
    let stalled = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number) => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        stalled = true;
        controller.abort();
      }, ms);
    };
    arm(stallMs);
    const outcome = await this.transport({
      body,
      signal: controller.signal,
      onProgress: (loaded, total) => {
        arm(loaded < total ? stallMs : stallMs + (total / floorBytesPerSecond) * 1000);
        if (isCurrent()) {
          this.update(entry, { status: 'uploading', progress: total > 0 ? Math.min(1, loaded / total) : 0 });
        }
      },
    }).finally(() => clearTimeout(watchdog));
    if (entry.inFlight === controller) {
      entry.inFlight = null;
    }
    return toAttemptResult(outcome, stalled);
  }

  private update(entry: Entry, state: AttachmentUploadState): void {
    entry.state = state;
    this.emit();
  }

  private emit(): void {
    this.listeners.forEach((listener) => listener());
  }
}
