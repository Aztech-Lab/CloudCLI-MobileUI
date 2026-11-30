import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { planUsageRegistry } from '@/modules/providers/index.js';
import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

/**
 * [local] The chat gateway's `plan-usage.*` frames name a provider, and a
 * socket hears only the providers it subscribed to (docs/fork/PLAN_USAGE.md).
 */

function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    frames: Array<Record<string, unknown>>;
    send: (data: string) => void;
  };
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Record<string, unknown>);
  return socket;
}

const RESET_MS = Date.now() + 3_600_000;
const fiveHour = (utilization: number) => ({ utilization, resetsAt: RESET_MS });
const settle = () => new Promise((resolve) => { setImmediate(resolve); });

test('a socket subscribes per provider, hears only those, and is let go of on close', async () => {
  const codex = planUsageRegistry.serviceFor('codex')!;
  const claude = planUsageRegistry.serviceFor('claude')!;
  // Fresh readings first: a subscribe then asks no one, so no Codex starts from a test.
  codex.observe(fiveHour(22));
  claude.observe(fiveHour(40));

  const socket = createFakeSocket();
  handleChatConnection(socket as never, { user: { id: 1 } } as never, {} as never);
  const send = async (message: Record<string, unknown>) => {
    socket.emit('message', Buffer.from(JSON.stringify(message)));
    await settle();
  };
  const planFrames = () => socket.frames.filter((frame) => frame.kind === 'plan_usage');
  const percents = () => planFrames().map((frame) => [frame.provider, (frame.usage as { fiveHour: { utilization: number } }).fiveHour.utilization]);

  try {
    await send({ type: 'plan-usage.subscribe', provider: 'codex' });
    assert.deepEqual(percents(), [['codex', 22]], 'answered at once with Codex\'s value');

    codex.observe(fiveHour(23));
    claude.observe(fiveHour(41));
    assert.deepEqual(percents(), [['codex', 22], ['codex', 23]], 'Claude\'s reading is not sent to a Codex subscriber');

    await send({ type: 'plan-usage.unsubscribe', provider: 'codex' });
    await send({ type: 'plan-usage.subscribe', provider: 'claude' });
    codex.observe(fiveHour(24));
    assert.deepEqual(percents(), [['codex', 22], ['codex', 23], ['claude', 41]], 'an unsubscribed provider is not heard');

    await send({ type: 'plan-usage.subscribe', provider: 'cursor' });
    await send({ type: 'plan-usage.subscribe' });
    assert.deepEqual(
      socket.frames.filter((frame) => frame.kind === 'protocol_error').map((frame) => frame.code),
      ['UNSUPPORTED_PROVIDER', 'UNSUPPORTED_PROVIDER'],
    );

    socket.emit('close');
    claude.observe(fiveHour(42));
    assert.equal(planFrames().length, 3, 'a closed socket hears nothing more');
  } finally {
    connectedClients.clear();
  }
});
