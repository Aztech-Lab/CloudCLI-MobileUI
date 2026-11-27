import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Square } from 'lucide-react';

import { useWebSocket } from '@/shared/context/WebSocketContext';

/** What a card's stop button names, for its accessible name and tooltip. */
const STOP_LABELS = {
  agent: { key: 'workflow.stopAgent', defaultValue: 'Stop agent' },
  workflow: { key: 'workflow.stopWorkflow', defaultValue: 'Stop workflow' },
} as const;

type StopTaskButtonProps = {
  /** The app session the task runs in. */
  sessionId: string;
  /** The id the task's events carry (`chat.stop-task` addresses it by this). */
  taskId: string;
  kind: keyof typeof STOP_LABELS;
};

/**
 * [local] Stops one running task — an agent, a workflow — on its own, as the desktop
 * app's stop does: the turn that launched it carries on and the task reports
 * back as stopped, which settles its card. It sends the same `chat.stop-task`
 * the background-tasks strip sends, so the server has one stop path.
 *
 * Only mounted while a task is running in a live session, so it needs the
 * socket only then. The 24px circle keeps the card header quiet; its hit area
 * reaches 40px so it can be tapped on a phone.
 */
export function StopTaskButton({ sessionId, taskId, kind }: StopTaskButtonProps) {
  const { t } = useTranslation();
  const { sendMessage } = useWebSocket();
  const [requested, setRequested] = useState(false);
  const label = t(STOP_LABELS[kind].key, { defaultValue: STOP_LABELS[kind].defaultValue });

  return (
    <button
      type="button"
      disabled={requested}
      onClick={() => {
        setRequested(true);
        sendMessage({ type: 'chat.stop-task', sessionId, taskId });
      }}
      aria-label={label}
      title={requested ? t('workflow.stopping', { defaultValue: 'Stopping…' }) : label}
      className="relative flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground/70 transition-colors before:absolute before:-inset-2 hover:bg-muted hover:text-destructive disabled:opacity-40"
    >
      <Square className="h-2.5 w-2.5 fill-current" />
    </button>
  );
}
