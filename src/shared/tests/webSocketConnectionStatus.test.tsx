import assert from 'node:assert/strict';

import { act, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

/**
 * Issue #582: when the chat socket dropped, nothing in the UI changed, so a
 * message typed during the outage was lost without the user noticing. The
 * provider now reports `connectionStatus`, which tells a lost connection
 * (`disconnected`) apart from the first handshake (`connecting`, which must not
 * flash a warning on every page load) and from the socket it swaps on purpose
 * when the auth token is refreshed (which must not read as lost either).
 */

type FakeAuth = { user: { id: number } | null; token: string | null; isLoading: boolean };

// Mutable so a test can hand the provider a refreshed token or sign the user
// out. `user` keeps one identity throughout; a fresh object would rebuild
// `connect` on every render.
const AUTH = vi.hoisted(() => {
  const user = { id: 1 };
  return { user, current: { user, token: 'token-1', isLoading: false } as FakeAuth };
});

vi.mock('@/modules/auth', () => ({
  useAuth: () => AUTH.current,
}));

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  // A real socket closed by the page still fires `close`; firing it here means
  // a swap that forgot to detach its handler would be caught.
  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  serverOpens() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  serverSends(frame: object) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  /** The network or the server ends the socket (or refuses the handshake). */
  serverDrops() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

const { WebSocketProvider } = await import('@/shared/context/WebSocketProvider');
const { useWebSocket } = await import('@/shared/context/WebSocketContext');

/** Every status the provider rendered, in order, so a one-render flash is caught too. */
let seen: string[] = [];
let isConnected: boolean | null = null;
let reconnect: () => void = () => {};

function RecordStatus() {
  const value = useWebSocket();
  seen.push(String(value.connectionStatus));
  useEffect(() => {
    reconnect = value.reconnect;
    isConnected = value.isConnected;
  });
  return null;
}

const renderProvider = () => render(<WebSocketProvider><RecordStatus /></WebSocketProvider>);
const socket = (index: number) => FakeWebSocket.instances[index] as FakeWebSocket;
const lastStatus = () => seen[seen.length - 1];
const pings = (index: number) => socket(index).sent.filter((frame) => JSON.parse(frame).type === 'connection.ping').length;
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  seen = [];
  isConnected = null;
  AUTH.current = { user: AUTH.user, token: 'token-1', isLoading: false };
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'hidden');
});

test('the first handshake reads as connecting, never as a lost connection', () => {
  renderProvider();
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(lastStatus(), 'connecting');
  assert.equal(isConnected, false);

  act(() => socket(0).serverOpens());
  assert.equal(lastStatus(), 'connected');
  assert.equal(isConnected, true);
  assert.ok(!seen.includes('disconnected'), `statuses seen: ${seen.join(', ')}`);
});

test('a dropped socket reads as disconnected through every failed retry, until one opens', () => {
  renderProvider();
  act(() => socket(0).serverOpens());

  act(() => socket(0).serverDrops());
  assert.equal(lastStatus(), 'disconnected');
  assert.equal(isConnected, false);

  // The retry is still handshaking: the connection is not back yet.
  act(() => { vi.advanceTimersByTime(3000); });
  assert.equal(FakeWebSocket.instances.length, 2);
  assert.equal(lastStatus(), 'disconnected');

  // The server is still unreachable.
  act(() => socket(1).serverDrops());
  assert.equal(lastStatus(), 'disconnected');

  act(() => { vi.advanceTimersByTime(3000); });
  assert.equal(FakeWebSocket.instances.length, 3);
  act(() => socket(2).serverOpens());
  assert.equal(lastStatus(), 'connected');
  assert.equal(isConnected, true);
});

test('a first attempt that fails reads as disconnected', () => {
  renderProvider();
  act(() => socket(0).serverDrops());
  assert.equal(lastStatus(), 'disconnected');

  act(() => { vi.advanceTimersByTime(3000); });
  act(() => socket(1).serverOpens());
  assert.equal(lastStatus(), 'connected');
});

test('a token refresh swaps the socket without ever reading as a lost connection', () => {
  const view = renderProvider();
  act(() => socket(0).serverOpens());

  AUTH.current = { ...AUTH.current, token: 'token-2' };
  view.rerender(<WebSocketProvider><RecordStatus /></WebSocketProvider>);

  assert.equal(FakeWebSocket.instances.length, 2, 'the refreshed token opened a new socket');
  assert.equal(socket(0).readyState, FakeWebSocket.CLOSED, 'the old-token socket was closed');
  assert.match(socket(1).url, /token=token-2/);
  // The new socket is still handshaking: not live yet, but not lost either.
  assert.equal(lastStatus(), 'connecting');
  assert.equal(isConnected, false);

  // No reconnect was scheduled for the socket closed on purpose.
  act(() => { vi.advanceTimersByTime(3000); });
  assert.equal(FakeWebSocket.instances.length, 2);

  act(() => socket(1).serverOpens());
  assert.equal(lastStatus(), 'connected');
  assert.ok(!seen.includes('disconnected'), `statuses seen: ${seen.join(', ')}`);
});

test('signing out while the socket is down does not carry the drop into the next sign-in', () => {
  const view = renderProvider();
  act(() => socket(0).serverOpens());
  act(() => socket(0).serverDrops());
  assert.equal(lastStatus(), 'disconnected');

  // The session expires (or the user signs out) during the outage.
  AUTH.current = { user: null, token: null, isLoading: false };
  view.rerender(<WebSocketProvider><RecordStatus /></WebSocketProvider>);
  assert.equal(lastStatus(), 'connecting', 'no connection is lost while nobody is signed in');
  act(() => { vi.advanceTimersByTime(3000); });
  assert.equal(FakeWebSocket.instances.length, 1, 'no reconnect while signed out');

  // Signing in again starts a fresh handshake, which must not read as lost.
  seen = [];
  AUTH.current = { user: AUTH.user, token: 'token-2', isLoading: false };
  view.rerender(<WebSocketProvider><RecordStatus /></WebSocketProvider>);
  assert.equal(FakeWebSocket.instances.length, 2);
  assert.ok(!seen.includes('disconnected'), `statuses seen after sign-in: ${seen.join(', ')}`);
  assert.equal(lastStatus(), 'connecting');

  act(() => socket(1).serverOpens());
  assert.equal(lastStatus(), 'connected');
});

test('signing out while connected stops reporting a live connection', () => {
  const view = renderProvider();
  act(() => socket(0).serverOpens());
  assert.equal(isConnected, true);

  AUTH.current = { user: null, token: null, isLoading: false };
  view.rerender(<WebSocketProvider><RecordStatus /></WebSocketProvider>);
  assert.equal(socket(0).readyState, FakeWebSocket.CLOSED, 'the socket was closed on sign-out');
  assert.equal(lastStatus(), 'connecting');
  assert.equal(isConnected, false, 'isConnected no longer reports the closed socket as live');
});

test('coming back to the page reconnects a dropped socket at once, not 3 s later', () => {
  renderProvider();
  act(() => socket(0).serverOpens());
  // The phone was locked; on unlock the dead socket's close arrives, queuing the 3 s retry.
  act(() => socket(0).serverDrops());
  assert.equal(FakeWebSocket.instances.length, 1);

  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(FakeWebSocket.instances.length, 2, 'a new socket right away');

  // The queued retry was dropped, so no second socket follows it.
  act(() => { vi.advanceTimersByTime(3000); });
  assert.equal(FakeWebSocket.instances.length, 2);
  act(() => socket(1).serverOpens());
  assert.equal(lastStatus(), 'connected');
});

test('coming back to the page pings an open socket and keeps it when the server answers', () => {
  renderProvider();
  act(() => socket(0).serverOpens());
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  act(() => { window.dispatchEvent(new Event('online')); });
  assert.equal(pings(0), 1, 'one ping for both events');

  act(() => socket(0).serverSends({ kind: 'connection_pong' }));
  act(() => { vi.advanceTimersByTime(10_000); });
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(lastStatus(), 'connected');
});

test('a half-open socket that stays silent after the resume ping is replaced at once', () => {
  const frames: string[] = [];
  function RecordFrames() {
    const { subscribe } = useWebSocket();
    useEffect(() => subscribe((event) => { frames.push(String(event.kind)); }), [subscribe]);
    return null;
  }
  render(<WebSocketProvider><RecordStatus /><RecordFrames /></WebSocketProvider>);
  act(() => socket(0).serverOpens());

  // iOS resumed the page: pageshow and visibilitychange, and the socket still reads OPEN.
  act(() => { window.dispatchEvent(new Event('pageshow')); });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(pings(0), 1);
  act(() => { vi.advanceTimersByTime(2_999); });
  assert.equal(FakeWebSocket.instances.length, 1, 'not before the timeout');

  act(() => { vi.advanceTimersByTime(1); });
  assert.equal(FakeWebSocket.instances.length, 2, 'a new socket right away');
  assert.equal(socket(0).readyState, FakeWebSocket.CLOSED, 'the dead socket was closed');
  assert.equal(lastStatus(), 'disconnected');

  // Closing the dead socket queued no retry of its own.
  act(() => { vi.advanceTimersByTime(3000); });
  assert.equal(FakeWebSocket.instances.length, 2);
  act(() => socket(1).serverOpens());
  assert.equal(lastStatus(), 'connected');
  assert.deepEqual(frames, ['websocket_reconnected'], 'the views catch up as after any reconnect');
});

test('a resume ping still unanswered when the page is hidden again does not condemn the socket', () => {
  renderProvider();
  act(() => socket(0).serverOpens());
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  setHidden(true);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  act(() => { vi.advanceTimersByTime(10_000); });
  assert.equal(FakeWebSocket.instances.length, 1);

  // The next resume checks again.
  setHidden(false);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(pings(0), 2);
});

test('a socket that closes while its ping is pending takes the ordinary retry, once', () => {
  renderProvider();
  act(() => socket(0).serverOpens());
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  act(() => socket(0).serverDrops());
  act(() => { vi.advanceTimersByTime(3000); });
  assert.equal(FakeWebSocket.instances.length, 2, 'only the 3 s retry, no second socket from the probe');
});

test('the UI can reconnect a dropped socket at once, and leaves a live one alone', () => {
  renderProvider();
  act(() => socket(0).serverOpens());
  act(() => reconnect());
  assert.equal(FakeWebSocket.instances.length, 1, 'an open socket is kept');

  act(() => socket(0).serverDrops());
  act(() => reconnect());
  assert.equal(FakeWebSocket.instances.length, 2, 'a new socket right away');
  act(() => reconnect());
  assert.equal(FakeWebSocket.instances.length, 2, 'one still connecting is kept');

  act(() => { vi.advanceTimersByTime(3000); });
  assert.equal(FakeWebSocket.instances.length, 2, 'the queued retry was dropped');
});

test('ws is the open socket: null while a handshake is pending, a new socket for each connection', () => {
  const exposed: unknown[] = [];
  function RecordSocket() {
    exposed.push(useWebSocket().ws);
    return null;
  }
  const view = render(<WebSocketProvider><RecordSocket /></WebSocketProvider>);
  assert.equal(exposed.at(-1), null);

  act(() => socket(0).serverOpens());
  assert.equal(exposed.at(-1), socket(0));

  act(() => socket(0).serverDrops());
  assert.equal(exposed.at(-1), null);
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  assert.equal(FakeWebSocket.instances.length, 2);
  assert.equal(exposed.at(-1), null, 'the retry is still connecting');
  act(() => socket(1).serverOpens());
  assert.equal(exposed.at(-1), socket(1));

  // A token refresh swaps the socket: consumers see the new one once it opens.
  AUTH.current = { user: AUTH.user, token: 'token-2', isLoading: false };
  view.rerender(<WebSocketProvider><RecordSocket /></WebSocketProvider>);
  assert.equal(FakeWebSocket.instances.length, 3);
  assert.equal(exposed.at(-1), null);
  act(() => socket(2).serverOpens());
  assert.equal(exposed.at(-1), socket(2));
});
