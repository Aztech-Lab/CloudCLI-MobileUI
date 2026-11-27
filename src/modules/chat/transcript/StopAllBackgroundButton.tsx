import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Square } from 'lucide-react';

import { cn } from '@/shared/utils';

// [local] How long the button waits for its confirming second tap.
const STOP_ALL_CONFIRM_MS = 4000;

type StopAllBackgroundButtonProps = {
  /** Sends `chat.stop-all-background` (ToolCardActionsContext's `stopAllBackground`). */
  stopAllBackground: () => void;
  /** Some of the work cannot be stopped from here (a Codex subagent): the button stops the rest. */
  leavesWorkRunning: boolean;
  /** Where the strip places it. */
  className?: string;
};

/**
 * [local] Stop (the composer's) ends only the current reply and leaves the
 * background work running; this stops all of it, on a second tap within a few
 * seconds of the first.
 */
export function StopAllBackgroundButton({ stopAllBackground, leavesWorkRunning, className }: StopAllBackgroundButtonProps) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) {
      return undefined;
    }
    const timer = setTimeout(() => setConfirming(false), STOP_ALL_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const stopAll = () => {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    stopAllBackground();
  };

  return (
    <button
      type="button"
      onClick={stopAll}
      title={leavesWorkRunning
        ? t('workflow.stopAllBackgroundCommandsHint', 'Stops every background command of this session. Agents keep running: they cannot be stopped from here. Stop only ends the current reply.')
        : t('workflow.stopAllBackgroundHint', 'Stops every background agent and command of this session. Stop only ends the current reply.')}
      className={cn(
        'flex flex-shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium',
        confirming ? 'bg-destructive text-destructive-foreground' : 'text-destructive hover:bg-destructive/10',
        className,
      )}
    >
      <Square className="h-2.5 w-2.5 fill-current" />
      {confirming
        ? t('workflow.stopAllBackgroundConfirm', 'Tap again to stop all')
        : leavesWorkRunning
          ? t('workflow.stopAllBackgroundCommands', 'Stop all background commands')
          : t('workflow.stopAllBackground', 'Stop all background work')}
    </button>
  );
}
