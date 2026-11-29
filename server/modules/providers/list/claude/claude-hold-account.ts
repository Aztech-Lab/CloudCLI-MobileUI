import { startsBackgroundWork } from '@/modules/providers/list/claude/claude-background-work.js';
import type { AnyRecord } from '@/shared/types.js';

/**
 * Whether a held process keeps its stdin open once a turn has ended, and why.
 * See docs/fork/BACKGROUND_WORK.md.
 *
 * It holds the evidence the turn left behind: a launch of lasting work, task
 * events (which, when the turn produced any, are the exact word on what still
 * runs) and ([local]) after an adoption, the relay turns the CLI still owes
 * and work held by the launch rule alone, which the tracker cannot see. The
 * held process owns the timers and the release; this only decides.
 */
export class HoldAccount {
  /** Held open for background work after the last turn that was reported. */
  held = false;
  // Set when a turn starts lasting work, cleared when the next `result`
  // settles: only turns with work still outstanding hold their process open.
  private launchedWork = false;
  // Set when the stream reports a task starting during this turn. Task events
  // are the exact word on what is still running, so when the turn produced
  // any, the tracker decides the hold; `startsBackgroundWork` is the fallback
  // for tools that emit none (Monitor, ScheduleWakeup, CronCreate, TaskCreate)
  // and for an SDK that does not report tasks at all.
  private sawTaskEvent = false;
  // [local] Whether a send was ever adopted into this process. Only then do
  // task reports owe a relay turn the hold has to wait for.
  private adopted = false;
  // [local] Task reports whose relay turn has not run yet. Closing stdin
  // while one is owed would cut that relay short.
  private relaysOwed = 0;
  // [local] Whether the last hold rested on the launch rule alone (a
  // ScheduleWakeup, CronCreate, ... with no task events), and whether the
  // adopted turn has to keep that hold: the tracker knows nothing of such work.
  private lastHoldWasStatic = false;
  private carriedStaticHold = false;

  /**
   * Reads one stream message, before the tracker applies it. `isOwnTaskReport`
   * says whether a `task_notification` reports a task of the session's own.
   */
  observe(message: AnyRecord, isOwnTaskReport: () => boolean): void {
    if (startsBackgroundWork(message)) {
      this.launchedWork = true;
    }
    if (message.type !== 'system') {
      return;
    }
    if (message.subtype === 'task_started') {
      this.sawTaskEvent = true;
    }
    // [local] After an adoption, a task of the session's own that reports in
    // (anything but a stop) owes the relay turn the CLI queues for it.
    if (this.adopted && message.subtype === 'task_notification' && message.status !== 'stopped' && isOwnTaskReport()) {
      this.relaysOwed += 1;
    }
  }

  /**
   * Decides the hold once a turn has settled. `hold` keeps stdin open;
   * `relayOnly` when nothing but an owed relay holds it, which is waited for
   * only a short while.
   *
   * When the turn reported its tasks, the tracker is the whole truth: an Agent
   * call without `run_in_background` is scored as background by
   * `startsBackgroundWork`, but the CLI runs it in the foreground and it has
   * settled before this `result`.
   */
  settle(stillOutstanding: boolean): { hold: boolean; relayOnly: boolean } {
    const holdForWork = this.sawTaskEvent ? stillOutstanding : this.launchedWork || stillOutstanding;
    const holdForRelay = this.relaysOwed > 0;
    const hold = holdForWork || this.carriedStaticHold || holdForRelay;
    this.lastHoldWasStatic = (holdForWork && !stillOutstanding) || this.carriedStaticHold;
    this.carriedStaticHold = false;
    this.clearTurnEvidence();
    this.held = hold;
    return { hold, relayOnly: hold && !holdForWork && !this.lastHoldWasStatic };
  }

  /**
   * [local] A relay turn that ended before the CLI read the adopted message.
   * It pays its relay; true when it was the last of the background work
   * (`workDone`) the process was held for, which then holds it no more.
   */
  settleRelayBeforeAdoptedEcho(workDone: boolean): boolean {
    this.payRelay();
    this.clearTurnEvidence();
    if (this.held && workDone) {
      this.held = false;
      return true;
    }
    return false;
  }

  /** [local] A relay turn ran. */
  payRelay(): void {
    this.relaysOwed = Math.max(0, this.relaysOwed - 1);
  }

  /** [local] No relay owed is waited for any longer. */
  forgiveRelays(): void {
    this.relaysOwed = 0;
  }

  /** The work the process was held for is over (stopped, or all of it stopped). */
  release(): void {
    this.held = false;
  }

  /**
   * [local] An adopted turn begins: a hold the launch rule made carries over
   * into it, and it gathers its own evidence. Returns the step that puts the
   * account back, should the message not be pushed after all.
   */
  beginAdoptedTurn(): () => void {
    const { launchedWork, sawTaskEvent } = this;
    this.carriedStaticHold = this.held && this.lastHoldWasStatic;
    this.clearTurnEvidence();
    return () => {
      this.launchedWork = launchedWork;
      this.sawTaskEvent = sawTaskEvent;
      this.carriedStaticHold = false;
    };
  }

  /** [local] The adopted message was pushed. */
  markAdopted(): void {
    this.adopted = true;
  }

  private clearTurnEvidence(): void {
    this.launchedWork = false;
    this.sawTaskEvent = false;
  }
}
