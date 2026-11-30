import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import { CONNECTION_PING_FRAME, PONG_TIMEOUT_MS, SocketLiveness } from '@/shared/socketLiveness';

const fakeSocket = () => {
  const sent: string[] = [];
  return { sent, socket: { send: (data: string) => sent.push(data) } as unknown as WebSocket };
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test('a socket that stays silent for the whole timeout after the ping is reported once', () => {
  const liveness = new SocketLiveness();
  const { sent, socket } = fakeSocket();
  const onSilent = vi.fn();

  liveness.check(socket, onSilent);
  assert.deepEqual(sent, [CONNECTION_PING_FRAME]);
  vi.advanceTimersByTime(PONG_TIMEOUT_MS - 1);
  assert.equal(onSilent.mock.calls.length, 0);
  vi.advanceTimersByTime(1);
  assert.equal(onSilent.mock.calls.length, 1);
  vi.advanceTimersByTime(PONG_TIMEOUT_MS * 3);
  assert.equal(onSilent.mock.calls.length, 1);
});

test('any frame heard before the timeout answers the ping, not only the pong', () => {
  const liveness = new SocketLiveness();
  const onSilent = vi.fn();

  liveness.check(fakeSocket().socket, onSilent);
  vi.advanceTimersByTime(1_000);
  liveness.heard();
  vi.advanceTimersByTime(PONG_TIMEOUT_MS);
  assert.equal(onSilent.mock.calls.length, 0);
});

test('a check in flight absorbs another one, and a later check pings again', () => {
  const liveness = new SocketLiveness();
  const { sent, socket } = fakeSocket();
  const onSilent = vi.fn();

  liveness.check(socket, onSilent);
  liveness.check(socket, onSilent);
  assert.equal(sent.length, 1);
  vi.advanceTimersByTime(PONG_TIMEOUT_MS);
  assert.equal(onSilent.mock.calls.length, 1);

  liveness.check(socket, onSilent);
  assert.equal(sent.length, 2);
});

test('a cancelled check never reports, and frees the next check', () => {
  const liveness = new SocketLiveness();
  const { sent, socket } = fakeSocket();
  const onSilent = vi.fn();

  liveness.check(socket, onSilent);
  liveness.cancel();
  vi.advanceTimersByTime(PONG_TIMEOUT_MS);
  assert.equal(onSilent.mock.calls.length, 0);
  liveness.check(socket, onSilent);
  assert.equal(sent.length, 2);
});
