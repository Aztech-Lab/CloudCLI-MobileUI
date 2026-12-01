import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { xhrAttachmentTransport } from '@/modules/chat/attachments/xhrAttachmentTransport';

// [local] One attachment, one XMLHttpRequest: what is sent, and how every way
// a request can end becomes an outcome.

const SERVER_ID = 'abcdefab-1234-4234-8234-123456789abc';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class ScriptedXhr {
  static last: ScriptedXhr;
  readonly upload: { onprogress: ((event: Partial<ProgressEvent>) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  method = '';
  url = '';
  body: FormData | null = null;
  readonly headers: Record<string, string> = {};
  responseHeaders: Record<string, string> = {};
  aborted = false;

  constructor() {
    ScriptedXhr.last = this;
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }

  getResponseHeader(name: string) {
    return this.responseHeaders[name] ?? null;
  }

  send(body: FormData) {
    this.body = body;
  }

  abort() {
    this.aborted = true;
    this.onabort?.();
  }

  respond(status: number, text: string, headers: Record<string, string> = {}) {
    this.status = status;
    this.responseText = text;
    this.responseHeaders = headers;
    this.onload?.();
  }
}

/** A synthetic token the client accepts as unexpired. */
const syntheticToken = () => {
  const now = Math.floor(Date.now() / 1000);
  const payload = btoa(JSON.stringify({ iat: now, exp: now + 3600 })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `synthetic.${payload}.signature`;
};

const photo = () => new File(['synthetic pixels'], 'photo.jpg', { type: 'image/jpeg' });
const start = (body = photo(), signal = new AbortController().signal, onProgress = vi.fn()) => ({
  outcome: xhrAttachmentTransport({ body, signal, onProgress }),
  xhr: ScriptedXhr.last,
  onProgress,
});

beforeEach(() => {
  vi.stubGlobal('XMLHttpRequest', ScriptedXhr);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the request', () => {
  it('posts the one file as multipart with a correlation id and the bearer token', () => {
    const token = syntheticToken();
    localStorage.setItem('auth-token', token);
    const file = photo();
    const { xhr } = start(file);
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe('/api/assets/files');
    expect(xhr.headers['X-Upload-Request-ID']).toMatch(UUID_PATTERN);
    expect(xhr.headers.Authorization).toBe(`Bearer ${token}`);
    expect(xhr.headers['Content-Type']).toBeUndefined();
    const sent = xhr.body!.getAll('files');
    expect(sent).toHaveLength(1);
    expect((sent[0] as File).name).toBe('photo.jpg');
  });

  it('reports upload progress, using the body size when the length is not computable', () => {
    const file = photo();
    const { xhr, onProgress } = start(file);
    xhr.upload.onprogress!({ loaded: 4, total: 16, lengthComputable: true });
    xhr.upload.onprogress!({ loaded: 8, total: 0, lengthComputable: false });
    expect(onProgress.mock.calls).toEqual([[4, 16], [8, file.size]]);
  });

  it('aborts the request when its signal aborts', async () => {
    const controller = new AbortController();
    const { outcome, xhr } = start(photo(), controller.signal);
    controller.abort();
    expect(xhr.aborted).toBe(true);
    await expect(outcome).resolves.toEqual({ kind: 'aborted' });
  });
});

describe('the outcome', () => {
  it('accepts the one descriptor the route returns', async () => {
    const { outcome, xhr } = start();
    xhr.respond(200, JSON.stringify({ attachments: [{ path: '/synthetic/photo.jpg' }] }));
    await expect(outcome).resolves.toEqual({ kind: 'uploaded', descriptor: { path: '/synthetic/photo.jpg' } });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('keeps a 4xx with its readable reason, and does not retry it', async () => {
    const { outcome, xhr } = start();
    xhr.respond(413, JSON.stringify({ error: 'Each file must be 10 MB or smaller.' }), { 'X-Upload-Request-ID': SERVER_ID });
    await expect(outcome).resolves.toEqual({
      kind: 'rejected', reason: 'server', retryable: false, detail: 'Each file must be 10 MB or smaller.',
    });
    expect(console.warn).toHaveBeenCalledWith({ event: 'attachment_upload_failed', requestId: SERVER_ID, phase: 'server', status: 413 });
  });

  it('retries a proxy error page, and keeps its own id when the echoed one is not a UUID', async () => {
    const { outcome, xhr } = start();
    xhr.respond(504, '<h1>Gateway timeout</h1>', { 'X-Upload-Request-ID': 'not-a-request-id' });
    await expect(outcome).resolves.toEqual({ kind: 'rejected', reason: 'server', retryable: true, detail: null });
    expect(console.warn).toHaveBeenCalledWith(expect.objectContaining({ requestId: xhr.headers['X-Upload-Request-ID'] }));
  });

  it('retries a dropped connection, logging no file name', async () => {
    const { outcome, xhr } = start();
    xhr.onerror!();
    await expect(outcome).resolves.toEqual({ kind: 'rejected', reason: 'network', retryable: true, detail: null });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/photo/);
  });

  it.each(['{', 'null', '{}', '{"attachments":[]}', '{"attachments":{}}', '{"attachments":[1,2]}'])(
    'retries a 200 whose body is not one descriptor: %s',
    async (text) => {
      const { outcome, xhr } = start();
      xhr.respond(200, text);
      await expect(outcome).resolves.toEqual({ kind: 'rejected', reason: 'server', retryable: true, detail: null });
    },
  );
});
