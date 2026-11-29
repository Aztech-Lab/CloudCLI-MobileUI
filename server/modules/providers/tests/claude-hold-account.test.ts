import assert from 'node:assert/strict';
import test from 'node:test';

import { HoldAccount } from '@/modules/providers/list/claude/claude-hold-account.js';

/**
 * The hold decision on its own, fed the stream messages that move it. The
 * runs that exercise it end to end are claude-runtime-hold and
 * claude-adopt-held.
 */

const launch = (name: string, input: Record<string, unknown> = {}) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id: `toolu_${name}`, name, input }] },
});
const taskStarted = { type: 'system', subtype: 'task_started', task_id: 't1' };
const report = (status: string) => ({ type: 'system', subtype: 'task_notification', task_id: 't1', status });
const ownTask = () => true;

test('a turn with nothing launched lets the process go', () => {
  const hold = new HoldAccount();
  hold.observe({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }, ownTask);
  assert.deepEqual(hold.settle(false), { hold: false, relayOnly: false });
  assert.equal(hold.held, false);
});

test('a launch with no task events holds by the launch rule, once', () => {
  const hold = new HoldAccount();
  hold.observe(launch('ScheduleWakeup'), ownTask);
  assert.deepEqual(hold.settle(false), { hold: true, relayOnly: false });
  assert.equal(hold.held, true);
  // The next turn launched nothing: the evidence was the last turn's.
  assert.deepEqual(hold.settle(false), { hold: false, relayOnly: false });
});

test('when the turn reported its tasks, the tracker decides', () => {
  const hold = new HoldAccount();
  // A foreground agent scores as a launch, but its task settled in the turn.
  hold.observe(launch('Agent'), ownTask);
  hold.observe(taskStarted, ownTask);
  assert.equal(hold.settle(false).hold, false);

  hold.observe(launch('Agent'), ownTask);
  hold.observe(taskStarted, ownTask);
  assert.equal(hold.settle(true).hold, true);
});

test('after an adoption a task report owes a relay, which alone holds briefly', () => {
  const hold = new HoldAccount();
  hold.observe(report('completed'), ownTask);
  assert.equal(hold.settle(false).hold, false, 'never adopted: no relay is owed');

  hold.markAdopted();
  hold.observe(report('stopped'), ownTask);
  hold.observe(report('completed'), () => false);
  assert.equal(hold.settle(false).hold, false, 'a stop or a nested task owes no relay');

  hold.observe(report('completed'), ownTask);
  assert.deepEqual(hold.settle(false), { hold: true, relayOnly: true });
  hold.payRelay();
  assert.equal(hold.settle(false).hold, false);
});

test('forgiven relays hold no more', () => {
  const hold = new HoldAccount();
  hold.markAdopted();
  hold.observe(report('completed'), ownTask);
  hold.observe(report('completed'), ownTask);
  hold.forgiveRelays();
  assert.equal(hold.settle(false).hold, false);
});

test('an adopted turn carries a hold the launch rule made, and gives it back when undone', () => {
  const hold = new HoldAccount();
  hold.observe(launch('CronCreate'), ownTask);
  hold.settle(false);

  const undo = hold.beginAdoptedTurn();
  undo();
  assert.equal(hold.settle(false).hold, false, 'undone: nothing carried');

  hold.observe(launch('CronCreate'), ownTask);
  hold.settle(false);
  hold.beginAdoptedTurn();
  assert.deepEqual(hold.settle(false), { hold: true, relayOnly: false }, 'the adopted turn keeps the hold');
});

test('undoing an adopted turn puts back the evidence gathered before it', () => {
  const hold = new HoldAccount();
  hold.observe(launch('Monitor'), ownTask);
  const undo = hold.beginAdoptedTurn();
  undo();
  assert.equal(hold.settle(false).hold, true);
});

test('a relay before the adopted echo pays its relay and reports the last of the work', () => {
  const hold = new HoldAccount();
  hold.markAdopted();
  hold.observe(launch('Monitor'), ownTask);
  hold.settle(false);
  hold.observe(report('completed'), ownTask);

  assert.equal(hold.settleRelayBeforeAdoptedEcho(false), false, 'work still running');
  assert.equal(hold.held, true);
  assert.equal(hold.settleRelayBeforeAdoptedEcho(true), true);
  assert.equal(hold.held, false);
  assert.equal(hold.settleRelayBeforeAdoptedEcho(true), false, 'reported once');
});
