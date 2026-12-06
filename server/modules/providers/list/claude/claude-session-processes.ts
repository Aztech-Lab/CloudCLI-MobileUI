import type { ClaudeRuntimeWriter, HeldClaudeProcess } from '@/modules/providers/list/claude/claude-held-process.js';

/**
 * [local] Every Claude CLI process started for a session, from its start
 * until the OS reported its exit, whatever its stdin or its registry entry
 * says meanwhile (a full Stop drops the entry while the process is still
 * winding down). This is what upholds "one process per session": a run that
 * starts a new process first retires every process the session still has.
 * See docs/fork/BACKGROUND_WORK.md.
 */
export class SessionProcesses {
  private readonly bySession = new Map<string, Set<HeldClaudeProcess>>();

  /** Counts the process for its session until it exits. Registering again changes nothing. */
  track(sessionKey: string, process: HeldClaudeProcess): void {
    const processes = this.bySession.get(sessionKey) ?? new Set<HeldClaudeProcess>();
    if (processes.has(process)) {
      return;
    }
    processes.add(process);
    this.bySession.set(sessionKey, processes);
    void process.exit.exited.then(() => this.forget(sessionKey, process));
  }

  has(sessionKey: string): boolean {
    return this.bySession.has(sessionKey);
  }

  /**
   * Ends every process of the session for sure, their streams handed to the
   * run that replaces them, and resolves once all have exited. Rejects when
   * one would not exit: the caller must not start another next to it.
   */
  async retireAll(sessionKey: string, successor: ClaudeRuntimeWriter): Promise<void> {
    const processes = [...(this.bySession.get(sessionKey) ?? [])];
    await Promise.all(processes.map((process) => process.retire(successor)));
  }

  private forget(sessionKey: string, process: HeldClaudeProcess): void {
    const processes = this.bySession.get(sessionKey);
    processes?.delete(process);
    if (processes?.size === 0) {
      this.bySession.delete(sessionKey);
    }
  }
}
