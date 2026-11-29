// A minimal Chrome DevTools Protocol client over Node's built-in WebSocket: one object per page
// target, with the few input and query helpers the smoke steps need.

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Surface Duo's two shapes: folded (one screen) and spanned. Both are touch screens. */
export const VIEWPORTS = {
  phone: { width: 466, height: 678 },
  spanned: { width: 890, height: 626 },
};

const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Surface Duo) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';

/** True when the element is laid out inside the viewport and not covered at its centre. */
const IS_SHOWN = `(el) => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
  const hit = document.elementFromPoint(
    Math.min(Math.max(r.x + r.width / 2, 0), innerWidth - 1),
    Math.min(Math.max(r.y + r.height / 2, 0), innerHeight - 1),
  );
  return Boolean(hit && (el.contains(hit) || hit.contains(el)));
}`;

/** Page expressions that find elements, and test them, for `tap`, `type` and `poll`. */
export const dom = {
  css: (selector) => `document.querySelector(${JSON.stringify(selector)})`,
  /** The shown element whose whole own text is `text`, as a reader would find it. */
  text: (text) => `[...document.querySelectorAll('body *')].find((el) => el.childElementCount === 0
    && el.textContent.trim() === ${JSON.stringify(text)} && (${IS_SHOWN})(el))`,
  shown: (element) => `(${IS_SHOWN})(${element})`,
};

export class CdpPage {
  #ws;
  #targetId;
  #cdpPort;
  #nextId = 0;
  #pending = new Map();
  #listeners = new Map();

  /** Opens a new tab in the browser listening on `cdpPort`, emulating a touch screen of `viewport`. */
  static async open(cdpPort, viewport) {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' });
    if (!response.ok) throw new Error(`CDP /json/new answered ${response.status}`);
    const target = await response.json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP socket failed to open')), { once: true });
    });
    const page = new CdpPage(ws, target.id, cdpPort);
    await page.#emulate(viewport);
    return page;
  }

  constructor(ws, targetId, cdpPort) {
    this.#ws = ws;
    this.#targetId = targetId;
    this.#cdpPort = cdpPort;
    ws.addEventListener('message', (event) => this.#dispatch(JSON.parse(event.data)));
  }

  #dispatch(message) {
    const settle = this.#pending.get(message.id);
    if (settle) {
      this.#pending.delete(message.id);
      settle(message);
      return;
    }
    [...(this.#listeners.get(message.method) ?? [])].forEach((listener) => listener(message.params));
  }

  async #emulate({ width, height }) {
    await Promise.all(['Page.enable', 'Runtime.enable', 'Log.enable'].map((method) => this.send(method)));
    await this.send('Emulation.setUserAgentOverride', { userAgent: MOBILE_UA, platform: 'Linux armv8l' });
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  }

  send(method, params = {}) {
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)));
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    this.#listeners.set(method, (this.#listeners.get(method) ?? new Set()).add(listener));
  }

  /** Resolves with the params of the next `method` event. */
  next(method) {
    return new Promise((resolve) => {
      const listener = (params) => {
        this.#listeners.get(method).delete(listener);
        resolve(params);
      };
      this.on(method, listener);
    });
  }

  /** Evaluates `expression` in the page (awaiting a promise) and returns its JSON value. */
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(`page eval threw: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  }

  /**
   * Polls `expression` until `until(value)` holds and returns that value. On timeout the error
   * names `what` and shows the last value, which is the diagnosis of a failed check.
   */
  async poll(what, expression, until, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    let value = await this.eval(expression);
    while (!until(value)) {
      if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs / 1000}s waiting for ${what}; last state: ${JSON.stringify(value)}`);
      await sleep(200);
      value = await this.eval(expression);
    }
    return value;
  }

  /** Loads `url` as a new document and resolves once its load event fired. */
  async navigate(url) {
    const loaded = this.next('Page.loadEventFired');
    await this.send('Page.navigate', { url });
    await loaded;
  }

  /** Taps the centre of the element `element` (a page expression, see `dom`) evaluates to. */
  async tap(element) {
    const point = await this.eval(`((el) => {
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return r.width && r.height ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    })(${element})`);
    if (!point) throw new Error(`nothing to tap at ${element}`);
    await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  /** Taps the field `element` evaluates to, focuses it and types `text` as one input event. */
  async type(element, text) {
    await this.tap(element);
    await this.eval(`(${element}).focus(), true`);
    await this.send('Input.insertText', { text });
  }

  async close() {
    this.#ws.close();
    await fetch(`http://127.0.0.1:${this.#cdpPort}/json/close/${this.#targetId}`);
  }
}

/**
 * Collects what the browser reports as errors across every page: uncaught exceptions,
 * console.error/assert calls and error-level log entries (failed loads, CSP, ...).
 */
export class ErrorLog {
  entries = [];

  attach(page, viewportName) {
    const add = (source, text) => this.entries.push({ source, text: `${text}`.split('\n')[0], viewport: viewportName });
    page.on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => add('exception', d.exception?.description ?? d.text));
    page.on('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type === 'error' || type === 'assert') add(`console.${type}`, args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    });
    page.on('Log.entryAdded', ({ entry }) => {
      if (entry.level === 'error') add(`log.${entry.source}`, `${entry.text}${entry.url ? ` (${entry.url})` : ''}`);
    });
  }

  since(index) {
    return this.entries.slice(index);
  }
}
