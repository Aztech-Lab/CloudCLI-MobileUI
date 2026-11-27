import type { ComponentProps } from 'react';

import { createTaskStopActions, ToolCardActionsContext } from '@/modules/chat/context/ToolCardActionsContext';
import { BackgroundTasksStrip } from '@/modules/chat/transcript/BackgroundTasksStrip';

type StripInSessionProps = ComponentProps<typeof BackgroundTasksStrip> & {
  /** The chat socket's send, which the stop actions go out on. */
  sendMessage: (frame: unknown) => void;
};

/** The background-tasks strip with the stop actions ChatInterface gives it for `sessionId`. */
export function StripInSession({ sendMessage, ...props }: StripInSessionProps) {
  const actions = { moveToBackground: null, refusedAt: new Map(), ...createTaskStopActions(props.sessionId, sendMessage) };
  return (
    <ToolCardActionsContext.Provider value={actions}>
      <BackgroundTasksStrip {...props} />
    </ToolCardActionsContext.Provider>
  );
}
