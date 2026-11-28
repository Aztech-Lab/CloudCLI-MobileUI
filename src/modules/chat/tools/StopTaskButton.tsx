import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Square } from 'lucide-react';

import { useToolCardActions } from '@/modules/chat/context/ToolCardActionsContext';

/** What a card's stop button names, for its accessible name and tooltip. */
const STOP_LABELS = {
  agent: { key: 'workflow.stopAgent', defaultValue: 'Stop agent' },
  workflow: { key: 'workflow.stopWorkflow', defaultValue: 'Stop workflow' },
} as const;

type StopTaskButtonProps = {
  /** The id the task's events carry (`chat.stop-task` addresses it by this). */
  taskId: string;
  kind: keyof typeof STOP_LABELS;
};

/**
 * [local] Stops one running task — an agent, a workflow — on its own, as the desktop
 * app's stop does: the turn that launched it carries on and the task reports
 * back as stopped, which settles its card. It stops through the same
 * `stopTask` action as the background-tasks strip (ToolCardActionsContext).
 * Renders nothing outside a live session.
 *
 * The 24px circle keeps the card header quiet; its hit area reaches 40px so it
 * can be tapped on a phone.
 */
export function StopTaskButton({ taskId, kind }: StopTaskButtonProps) {
  const { t } = useTranslation();
  const { stopTask } = useToolCardActions();
  const [requested, setRequested] = useState(false);
  if (!stopTask) {
    return null;
  }
  const label = t(STOP_LABELS[kind].key, { defaultValue: STOP_LABELS[kind].defaultValue });

  return (
    <button
      type="button"
      disabled={requested}
      onClick={() => {
        setRequested(true);
        stopTask(taskId);
      }}
      aria-label={label}
      data-slot="stop-task"
      title={requested ? t('workflow.stopping', { defaultValue: 'Stopping…' }) : label}
      className="relative flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground/70 transition-colors before:absolute before:-inset-2 hover:bg-muted hover:text-destructive disabled:opacity-40"
    >
      <Square className="h-2.5 w-2.5 fill-current" />
    </button>
  );
}
