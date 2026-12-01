import { vi } from 'vitest';

/**
 * [local] An XMLHttpRequest that sends through the global `fetch`, so the
 * composer tests that fake the server by stubbing `fetch` also see the
 * attachment uploads, which go through XMLHttpRequest for their progress.
 * Supports what xhrAttachmentTransport uses, and nothing more.
 */
class FetchBackedXhr {
  readonly upload: { onprogress: ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  private method = 'GET';
  private url = '';
  private readonly headers: Record<string, string> = {};
  private responseHeaders: Headers | null = null;
  private readonly controller = new AbortController();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  getResponseHeader(name: string): string | null {
    return this.responseHeaders?.get(name) ?? null;
  }

  abort(): void {
    this.controller.abort();
    this.onabort?.();
  }

  send(body: FormData): void {
    fetch(this.url, { method: this.method, headers: this.headers, body, signal: this.controller.signal }).then(
      async (response) => {
        this.status = response.status;
        this.responseHeaders = response.headers;
        this.responseText = await response.text();
        this.onload?.();
      },
      () => {
        if (!this.controller.signal.aborted) {
          this.onerror?.();
        }
      },
    );
  }
}

/** Call where the test stubs `fetch`; `vi.unstubAllGlobals` removes it again. */
export const installFetchBackedXhr = () => vi.stubGlobal('XMLHttpRequest', FetchBackedXhr);
