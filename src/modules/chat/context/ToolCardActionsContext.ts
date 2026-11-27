import { createContext, useContext } from 'react';

/**
 * [local] What a running tool card can ask of the session's turn.
 *
 * `moveToBackground` sends `chat.background-task` for one running foreground
 * call (a shell command or subagent), as Ctrl+B does in the terminal. It is
 * null whenever that cannot work: no turn is running, the provider cannot
 * move work aside, or the transcript is rendered outside a live session (an
 * export). `refusedAt` holds, per tool_use id, when the server last answered
 * that nothing was moved, so the card can say so.
 *
 * `stopTask` sends `chat.stop-task` for one running task (an agent, a
 * workflow, a background command) by the id its task events carry: the turn
 * carries on and the task reports back as stopped. `stopAllBackground` sends
 * `chat.stop-all-background`. The agent and workflow cards and the
 * background-tasks strip all stop through these, so one place addresses the
 * session (createTaskStopActions). Both are null outside a live session.
 */
export type ToolCardActions = {
  moveToBackground: ((toolUseId: string) => void) | null;
  refusedAt: ReadonlyMap<string, number>;
  stopTask: ((taskId: string) => void) | null;
  stopAllBackground: (() => void) | null;
};

/** The stop actions for `sessionId`, sent on the chat socket; none before a session exists. */
export function createTaskStopActions(
  sessionId: string | null,
  send: (frame: unknown) => void,
): Pick<ToolCardActions, 'stopTask' | 'stopAllBackground'> {
  if (!sessionId) {
    return { stopTask: null, stopAllBackground: null };
  }
  return {
    stopTask: (taskId) => send({ type: 'chat.stop-task', sessionId, taskId }),
    stopAllBackground: () => send({ type: 'chat.stop-all-background', sessionId }),
  };
}

const NO_REFUSALS: ReadonlyMap<string, number> = new Map();

export const ToolCardActionsContext = createContext<ToolCardActions>({
  moveToBackground: null,
  refusedAt: NO_REFUSALS,
  stopTask: null,
  stopAllBackground: null,
});

/** The running tool card's actions; inert outside ChatInterface. */
export function useToolCardActions(): ToolCardActions {
  return useContext(ToolCardActionsContext);
}
