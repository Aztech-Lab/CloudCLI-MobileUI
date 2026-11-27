import type { ClaudeQueryControls } from '@/shared/types.js';

/**
 * The control surface of a scripted Claude SDK query where nothing happens:
 * every request is answered, nothing is moved to the background or cancelled,
 * and the interrupt sends no receipt (an older CLI). A test spreads its own
 * behaviour over it, so a stand-in always has the whole surface the runtime
 * calls, as the real SDK query does.
 */
export function idleQueryControls(): ClaudeQueryControls {
  return {
    interrupt: async () => undefined,
    stopTask: async () => {},
    backgroundTasks: async () => false,
    setModel: async () => {},
    setPermissionMode: async () => {},
    applyFlagSettings: async () => {},
    cancelAsyncMessage: async () => false,
  };
}
