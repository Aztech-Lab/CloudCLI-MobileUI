import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import { Shimmer, StatusDot } from '@/shared/ui';
import type { BackgroundTaskSummary, SessionActivity } from '@/shared/types';
import { describeBackgroundTask, ownBackgroundTasks } from '@/modules/chat/utils/backgroundTasks';
import { useElapsedSeconds } from '@/modules/chat/hooks/useElapsedSeconds';
import { useTurnOutputTokens } from '@/modules/chat/hooks/useLiveTokens';
import { formatElapsed, formatOutputTokens } from '@/modules/chat/utils/liveMetrics';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

type ActivityIndicatorProps = {
  activity: SessionActivity | null;
  /** [local] The session the activity is for: its turn's live output tokens show beside the time. */
  sessionId?: string | null;
  /** [local] The checklist step in progress: named in place of the rotating action words. */
  stepLabel?: string | null;
  onAbort?: () => void;
  isInputFocused?: boolean;
};

const ACTION_KEYS = [
  'claudeStatus.actions.thinking',
  'claudeStatus.actions.processing',
  'claudeStatus.actions.analyzing',
  'claudeStatus.actions.working',
  'claudeStatus.actions.computing',
  'claudeStatus.actions.reasoning',
];
const DEFAULT_ACTION_WORDS = ['Thinking', 'Processing', 'Analyzing', 'Working', 'Computing', 'Reasoning'];
const EXIT_ANIMATION_MS = 220;

/** What the background work is: the one task by kind and name, or how many when there are several. */
function describeBackgroundTasks(allTasks: BackgroundTaskSummary[], t: TFunction): string {
  const tasks = ownBackgroundTasks(allTasks);
  return tasks.length === 1
    ? describeBackgroundTask(tasks[0], t)
    : t('claudeStatus.backgroundTask.count', { count: tasks.length, defaultValue: '{{count}} tasks' });
}

/**
 * Minimal response-in-progress indicator, in the spirit of the inline status
 * lines in Claude Code / Codex / OpenCode: a shimmering activity label, the
 * elapsed time, and an interrupt affordance. Rendered only while the viewed
 * session has an entry in the processing map; it disappears the instant that
 * entry is removed.
 *
 * A session whose turn has ended while the tasks it launched still run is
 * drawn in the workflow and agent cards' purple, naming the work, and with no
 * Stop: nothing is responding, and the composer can send.
 *
 * Rendered by chat's ChatComposer above the input so the user can see and
 * interrupt the in-flight turn without leaving the composer.
 */
export default function ActivityIndicator({ activity, sessionId = null, stepLabel = null, onAbort, isInputFocused = false }: ActivityIndicatorProps) {
  const { t } = useTranslation('chat');
  // The last activity shown, kept after `activity` clears so the tab can animate out.
  const [lastActivity, setLastActivity] = useState<SessionActivity | null>(activity);
  if (activity && activity !== lastActivity) {
    setLastActivity(activity);
  }
  const renderedActivity = activity ?? lastActivity;
  const isExiting = !activity && lastActivity !== null;
  const startedAt = renderedActivity?.startedAt ?? null;
  const elapsedSeconds = useElapsedSeconds(startedAt);
  const turnOutputTokens = useTurnOutputTokens(sessionId);

  useEffect(() => {
    if (!isExiting) return;
    const timer = setTimeout(() => setLastActivity(null), EXIT_ANIMATION_MS);
    return () => clearTimeout(timer);
  }, [isExiting]);

  if (!renderedActivity) return null;

  const isBackground = Boolean(renderedActivity.background);
  const actionWords = ACTION_KEYS.map((key, i) => t(key, { defaultValue: DEFAULT_ACTION_WORDS[i] }));
  const label = isBackground
    ? t('claudeStatus.backgroundWork', 'Background work')
    : (stepLabel || renderedActivity.statusText || actionWords[Math.floor(elapsedSeconds / 4) % actionWords.length])
      .replace(/\.+$/, '');
  const detail = isBackground ? describeBackgroundTasks(renderedActivity.tasks ?? [], t) : '';

  const elapsedLabel = formatElapsed(elapsedSeconds, t);
  // [local] Only while a reply is streaming, and from its first token: the
  // count belongs to the turn, not to background work.
  const showsTokens = !isBackground && turnOutputTokens !== null;
  const tabSurfaceClassName = [
    'chat-activity-tab inline-flex h-8 items-center rounded-b-none rounded-t-lg border border-b-0 bg-card px-3 text-xs transition-all duration-200',
    isInputFocused
      ? 'border-primary/30 shadow-[0_-1px_2px_hsl(var(--foreground)/0.08),1px_0_2px_hsl(var(--foreground)/0.06),-1px_0_2px_hsl(var(--foreground)/0.06)]'
      : 'border-border/50 shadow-[0_-1px_1px_hsl(var(--foreground)/0.04),1px_0_1px_hsl(var(--foreground)/0.03),-1px_0_1px_hsl(var(--foreground)/0.03)]',
  ].join(' ');

  return (
    <div
      className={`pointer-events-none bg-transparent ${
        isExiting ? 'chat-activity-exit' : 'chat-activity-enter'
      }`}
    >
      <div className="flex items-end justify-between gap-2">
        <div className={`${tabSurfaceClassName} min-w-0 max-w-full gap-2`}>
          <ContinuousCorners />
          <StatusDot
            tone={isBackground ? 'background' : 'alive'}
            className={`h-1.5 w-1.5 shrink-0 ${isBackground ? 'bg-purple-500 dark:bg-purple-400' : 'bg-primary'}`}
            aria-hidden
          />
          {/* [local] The label gives way first when the tab is too narrow: the numbers never truncate. */}
          <Shimmer className={`${showsTokens ? 'min-w-0 truncate' : 'shrink-0'} font-medium`}>{`${label}…`}</Shimmer>
          {detail && (
            <span className="min-w-0 truncate text-muted-foreground" title={detail}>{detail}</span>
          )}
          <span className="shrink-0 tabular-nums text-muted-foreground/60">{elapsedLabel}</span>
          {showsTokens && (
            <span data-slot="activity-tokens" className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground/60">
              {`· ${formatOutputTokens(turnOutputTokens)}`}
            </span>
          )}
        </div>

        {renderedActivity.canInterrupt && onAbort && (
          <button
            type="button"
            onClick={onAbort}
            className={`${tabSurfaceClassName} pointer-events-auto gap-1.5 text-muted-foreground hover:bg-card hover:text-destructive`}
            aria-label={t('claudeStatus.stop', { defaultValue: 'Stop' })}
            data-slot="activity-stop"
          >
            <svg className="h-2.5 w-2.5 fill-current" viewBox="0 0 24 24" aria-hidden>
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
            <span>{t('claudeStatus.stop', { defaultValue: 'Stop' })}</span>
            <kbd className="hidden rounded border border-border/60 px-1 text-[10px] text-muted-foreground/70 sm:inline-block">
              esc
            </kbd>
          </button>
        )}
      </div>
    </div>
  );
}
