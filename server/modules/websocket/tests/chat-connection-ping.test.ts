import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

test('a connection.ping is answered with a connection_pong on the same socket', async () => {
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1,
    frames: [] as Array<Record<string, unknown>>,
    send(data: string) { this.frames.push(JSON.parse(data) as Record<string, unknown>); },
  });
  try {
    handleChatConnection(socket as never, { user: { id: 1 } } as never, { runtime: {} as never });
    socket.emit('message', Buffer.from(JSON.stringify({ type: 'connection.ping' })));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(socket.frames, [{ kind: 'connection_pong' }]);
  } finally {
    connectedClients.clear();
  }
});
