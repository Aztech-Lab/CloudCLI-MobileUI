import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttachmentUploads, UPLOAD_POLICY } from '@/modules/chat/attachments/attachmentUploads';
import type { UploadOutcome, UploadRequest } from '@/modules/chat/attachments/attachmentUploads';

// [local] The upload state machine, against a scripted transport and fake timers.

type Call = UploadRequest & { readonly settle: (outcome: UploadOutcome) => void; aborted: boolean };

/** A transport whose requests the test drives: progress, outcome, or nothing (a stall). */
const scriptedTransport = () => {
  const calls: Call[] = [];
  const transport = (request: UploadRequest) => new Promise<UploadOutcome>((resolve) => {
    const call: Call = { ...request, settle: resolve, aborted: false };
    request.signal.addEventListener('abort', () => {
      call.aborted = true;
      resolve({ kind: 'aborted' });
    });
    calls.push(call);
  });
  return { calls, transport };
};

const file = (name: string, bytes = 1000) => new File([new Uint8Array(bytes)], name, { type: 'image/png' });
const uploaded = (descriptor: unknown): UploadOutcome => ({ kind: 'uploaded', descriptor });
/** Lets the store's awaits (slot, preparation, transport) run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

let calls: Call[];
let store: AttachmentUploads;
let prepare: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  const scripted = scriptedTransport();
  calls = scripted.calls;
  prepare = vi.fn(async (attached: File) => attached);
  store = new AttachmentUploads(scripted.transport, prepare);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('attach → progress → uploaded', () => {
  it('starts the upload on attach, reports progress, and hands the send its descriptor', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    expect(store.stateOf(photo)).toEqual({ status: 'uploading', progress: null });
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toBe(photo);

    calls[0].onProgress(250, 1000);
    expect(store.stateOf(photo)).toEqual({ status: 'uploading', progress: 0.25 });
    expect(store.progressOf([photo])).toBe(0.25);

    const send = store.whenUploaded([photo]);
    calls[0].settle(uploaded({ path: '/synthetic/photo.png' }));
    await expect(send).resolves.toEqual([{ path: '/synthetic/photo.png' }]);
    expect(store.stateOf(photo)).toEqual({ status: 'uploaded', descriptor: { path: '/synthetic/photo.png' } });
    expect(store.allUploaded([photo])).toBe(true);
  });

  it('notifies subscribers on every change and keeps an unchanged state the same object', async () => {
    const photo = file('photo.png');
    const listener = vi.fn();
    store.subscribe(listener);
    store.sync([photo]);
    await flush();
    const before = store.stateOf(photo);
    expect(store.stateOf(photo)).toBe(before);
    calls[0].onProgress(1, 2);
    expect(listener).toHaveBeenCalled();
    expect(store.stateOf(photo)).not.toBe(before);
  });

  it('resolves a send at once when its files are already uploaded', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    await flush();
    calls[0].settle(uploaded('d1'));
    await flush();
    await expect(store.whenUploaded([photo])).resolves.toEqual(['d1']);
    await expect(store.whenUploaded([])).resolves.toEqual([]);
  });
});

describe('stall → retry → failed', () => {
  it('aborts an attempt with no progress for the stall window, retries once, then fails', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    const send = store.whenUploaded([photo]);
    await flush();

    await vi.advanceTimersByTimeAsync(UPLOAD_POLICY.stallMs - 1);
    expect(calls[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[0].aborted).toBe(true);
    await flush();
    expect(calls).toHaveLength(2);
    expect(store.stateOf(photo)?.status).toBe('uploading');

    await vi.advanceTimersByTimeAsync(UPLOAD_POLICY.stallMs);
    expect(calls[1].aborted).toBe(true);
    expect(store.stateOf(photo)).toEqual({ status: 'failed', reason: 'stalled', detail: null });
    await expect(send).resolves.toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('succeeds on the retry after one stall', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    const send = store.whenUploaded([photo]);
    await flush();
    await vi.advanceTimersByTimeAsync(UPLOAD_POLICY.stallMs);
    await flush();
    calls[1].settle(uploaded('d1'));
    await expect(send).resolves.toEqual(['d1']);
  });

  it('never cuts an upload that keeps making progress', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    await flush();
    for (let step = 1; step <= 5; step++) {
      await vi.advanceTimersByTimeAsync(UPLOAD_POLICY.stallMs - 1000);
      calls[0].onProgress(step * 100, 1000);
    }
    expect(calls[0].aborted).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('gives the response the time the buffered bytes may need once every byte is handed over', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    await flush();
    const total = 640 * 1024;
    calls[0].onProgress(total, total);
    const grace = UPLOAD_POLICY.stallMs + (total / UPLOAD_POLICY.floorBytesPerSecond) * 1000;
    await vi.advanceTimersByTimeAsync(grace - 1);
    expect(calls[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[0].aborted).toBe(true);
  });

  it('retries a dropped connection or a 5xx once, and never a 4xx', async () => {
    const dropped = file('dropped.png');
    const refused = file('refused.png');
    store.sync([dropped, refused]);
    await flush();
    calls[0].settle({ kind: 'rejected', reason: 'network', retryable: true, detail: null });
    calls[1].settle({ kind: 'rejected', reason: 'server', retryable: false, detail: 'Each file must be 10 MB or smaller.' });
    await flush();
    expect(calls).toHaveLength(3);
    expect(calls[2].body).toBe(dropped);
    expect(store.stateOf(refused)).toEqual({ status: 'failed', reason: 'server', detail: 'Each file must be 10 MB or smaller.' });
    calls[2].settle({ kind: 'rejected', reason: 'network', retryable: true, detail: null });
    await flush();
    expect(store.stateOf(dropped)).toEqual({ status: 'failed', reason: 'network', detail: null });
    expect(store.failureCount([dropped, refused])).toBe(2);
    expect(store.firstFailure([dropped, refused])).toBe(store.stateOf(dropped));
  });

  it('restarts a failed upload when a send asks for it, and on tap-to-retry', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    await flush();
    calls[0].settle({ kind: 'rejected', reason: 'server', retryable: false, detail: null });
    await flush();
    expect(store.stateOf(photo)?.status).toBe('failed');

    const send = store.whenUploaded([photo]);
    await flush();
    expect(calls).toHaveLength(2);
    calls[1].settle({ kind: 'rejected', reason: 'server', retryable: false, detail: null });
    await expect(send).resolves.toBeNull();

    store.retry(photo);
    await flush();
    expect(calls).toHaveLength(3);
    calls[2].settle(uploaded('d1'));
    await flush();
    expect(store.stateOf(photo)?.status).toBe('uploaded');
  });

  it('prepares a file once, however many attempts it takes', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    await flush();
    calls[0].settle({ kind: 'rejected', reason: 'network', retryable: true, detail: null });
    await flush();
    expect(calls).toHaveLength(2);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('ends in a visible failure, not a wait forever, when preparing throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    prepare.mockRejectedValueOnce(new Error('synthetic bug'));
    const photo = file('photo.png');
    store.sync([photo]);
    const send = store.whenUploaded([photo]);
    await expect(send).resolves.toBeNull();
    expect(store.stateOf(photo)).toEqual({ status: 'failed', reason: 'error', detail: null });
  });
});

describe('remove → abort', () => {
  it('aborts the request of a file removed from the composer and ends a send waiting on it', async () => {
    const photo = file('photo.png');
    const other = file('other.png');
    store.sync([photo, other]);
    const send = store.whenUploaded([photo, other]);
    await flush();
    store.sync([other]);
    expect(calls[0].aborted).toBe(true);
    expect(store.stateOf(photo)).toBeNull();
    await expect(send).resolves.toBeNull();
    // The aborted run does not come back to life, and it frees its slot.
    await vi.advanceTimersByTimeAsync(UPLOAD_POLICY.stallMs * 3);
    expect(calls.filter((call) => call.body === photo)).toHaveLength(1);
  });

  it('keeps an uploaded descriptor for a file that comes back, without uploading it again', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    await flush();
    calls[0].settle(uploaded('d1'));
    await flush();
    store.sync([]);
    store.sync([photo]);
    await flush();
    expect(calls).toHaveLength(1);
    await expect(store.whenUploaded([photo])).resolves.toEqual(['d1']);
  });
});

describe('resume → restart', () => {
  it('restarts every request in flight on a fresh one, without spending the retry', async () => {
    const photo = file('photo.png');
    store.sync([photo]);
    const send = store.whenUploaded([photo]);
    await flush();
    calls[0].onProgress(500, 1000);

    store.restartInFlight();
    expect(calls[0].aborted).toBe(true);
    expect(store.stateOf(photo)).toEqual({ status: 'uploading', progress: null });
    await flush();
    expect(calls).toHaveLength(2);

    // The restarted upload still has its automatic retry.
    await vi.advanceTimersByTimeAsync(UPLOAD_POLICY.stallMs);
    await flush();
    expect(calls).toHaveLength(3);
    calls[2].settle(uploaded('d1'));
    await expect(send).resolves.toEqual(['d1']);
  });

  it('leaves finished and failed uploads alone', async () => {
    const done = file('done.png');
    const failed = file('failed.png');
    store.sync([done, failed]);
    await flush();
    calls[0].settle(uploaded('d1'));
    calls[1].settle({ kind: 'rejected', reason: 'server', retryable: false, detail: null });
    await flush();
    store.restartInFlight();
    await flush();
    expect(calls).toHaveLength(2);
  });
});

describe('concurrency', () => {
  it('runs at most two uploads at once, so a queued request never looks stalled', async () => {
    const files = ['a', 'b', 'c'].map((name) => file(`${name}.png`));
    store.sync(files);
    await flush();
    expect(calls.map((call) => call.body.name)).toEqual(['a.png', 'b.png']);
    expect(store.stateOf(files[2])).toEqual({ status: 'uploading', progress: null });

    // The third file waits longer than a stall window without being aborted.
    await vi.advanceTimersByTimeAsync(UPLOAD_POLICY.stallMs - 1);
    calls[0].settle(uploaded('a'));
    await flush();
    expect(calls.map((call) => call.body.name)).toEqual(['a.png', 'b.png', 'c.png']);
    expect(calls[2].aborted).toBe(false);
  });

  it('weighs each file the same in the overall progress', async () => {
    const files = [file('a.png'), file('b.png')];
    store.sync(files);
    await flush();
    expect(store.progressOf(files)).toBeNull();
    calls[0].onProgress(1000, 1000);
    calls[1].onProgress(0, 1000);
    expect(store.progressOf(files)).toBe(0.5);
  });
});
