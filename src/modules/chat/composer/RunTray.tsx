import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ChevronDown } from 'lucide-react';

import { Shimmer, StatusDot } from '@/shared/ui';
import type { BackgroundTaskSummary, SessionActivity } from '@/shared/types';
import { cn } from '@/shared/utils';
import type { ChecklistEntry } from '@shared/checklist';
import { describeBackgroundTask, ownBackgroundTasks } from '@/modules/chat/utils/backgroundTasks';
import { useElapsedSeconds } from '@/modules/chat/hooks/useElapsedSeconds';
import { useTurnOutputTokens } from '@/modules/chat/hooks/useLiveTokens';
import { formatElapsed, formatOutputTokens } from '@/modules/chat/utils/liveMetrics';
import { activeStepLabel, type TaskChecklistView } from '@/modules/chat/utils/taskChecklist';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

type RunTrayProps = {
  activity: SessionActivity | null;
  /** [local] The session the activity is for: its turn's live output tokens show beside the time. */
  sessionId?: string | null;
  /** [local] The session's current checklist (docs/fork/TASK_CHECKLIST.md), drawn as the tray's rows. */
  checklist?: TaskChecklistView | null;
  onAbort?: () => void;
};

/**
 * What the tray is showing (docs/fork/LAYOUT.md, "Dock"): a turn in flight, the background work a
 * finished turn left running, or, with nothing running, a checklist that still has steps to do.
 */
type TrayMode = 'turn' | 'background' | 'checklist';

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
/** How long a step just ticked off stays in the list, so its tick and strike-through are seen. */
const FRESH_STEP_MS = 900;
/** Pending steps shown after the current one; the rest are counted. */
const UPCOMING_SHOWN = 2;

type TrayContent = { mode: TrayMode; activity: SessionActivity | null; checklist: TaskChecklistView | null };

const modeOf = (activity: SessionActivity | null, checklist: TaskChecklistView | null): TrayMode | null => {
  if (activity) return activity.background ? 'background' : 'turn';
  return checklist && checklist.done < checklist.total ? 'checklist' : null;
};

/** What the background work is: the one task by kind and name, or how many when there are several. */
function describeBackgroundTasks(allTasks: BackgroundTaskSummary[], t: TFunction): string {
  const tasks = ownBackgroundTasks(allTasks);
  return tasks.length === 1
    ? describeBackgroundTask(tasks[0], t)
    : t('claudeStatus.backgroundTask.count', { count: tasks.length, defaultValue: '{{count}} tasks' });
}

/** The header's words for each mode: its label and the quieter detail beside it. */
const HEADLINES: Record<TrayMode, (content: TrayContent, t: TFunction, elapsedSeconds: number) => { label: string; detail: string }> = {
  turn: ({ activity, checklist }, t, elapsedSeconds) => {
    const words = ACTION_KEYS.map((key, i) => t(key, { defaultValue: DEFAULT_ACTION_WORDS[i] }));
    const label = activeStepLabel(checklist) || activity?.statusText || words[Math.floor(elapsedSeconds / 4) % words.length];
    return { label: `${label.replace(/\.+$/, '')}…`, detail: '' };
  },
  background: ({ activity }, t) => ({
    label: `${t('claudeStatus.backgroundWork', 'Background work')}…`,
    detail: describeBackgroundTasks(activity?.tasks ?? [], t),
  }),
  checklist: ({ checklist }, t) => ({
    label: t('taskChecklist.tray', { done: checklist?.done ?? 0, total: checklist?.total ?? 0 }),
    detail: checklist?.current ? t('taskChecklist.next', { step: checklist.current.content }) : '',
  }),
};

/**
 * Ids of the steps ticked off since the last render, kept for FRESH_STEP_MS so the row can show
 * its tick and strike-through before it folds into the done count.
 */
function useFreshlyDone(entries: readonly ChecklistEntry[]): ReadonlySet<string> {
  const previous = useRef(new Map<string, ChecklistEntry['status']>());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ticked = entries
      .filter((entry) => entry.status === 'completed' && previous.current.has(entry.id) && previous.current.get(entry.id) !== 'completed')
      .map((entry) => entry.id);
    previous.current = new Map(entries.map((entry) => [entry.id, entry.status]));
    if (ticked.length === 0) return undefined;
    setFresh((current) => new Set([...current, ...ticked]));
    const timer = setTimeout(() => setFresh((current) => new Set([...current].filter((id) => !ticked.includes(id)))), FRESH_STEP_MS);
    return () => clearTimeout(timer);
  }, [entries]);
  return fresh;
}

/** Which steps show: done ones on request (or just ticked), the current one, the next two pending. */
function visibleSteps(view: TaskChecklistView, showDone: boolean, fresh: ReadonlySet<string>) {
  const currentId = view.current?.id ?? null;
  const pending = view.entries.filter((entry) => entry.status !== 'completed' && entry.id !== currentId);
  const upcoming = new Set(pending.slice(0, UPCOMING_SHOWN).map((entry) => entry.id));
  const lastUpcoming = pending[Math.min(UPCOMING_SHOWN, pending.length) - 1]?.id ?? null;
  return {
    isVisible: (entry: ChecklistEntry) => (entry.status === 'completed'
      ? showDone || fresh.has(entry.id)
      : entry.id === currentId || upcoming.has(entry.id)),
    moreAfter: (entry: ChecklistEntry) => (entry.id === lastUpcoming ? pending.length - UPCOMING_SHOWN : 0),
    currentId,
  };
}

function StepMark() {
  return (
    <svg data-slot="run-tray-mark" viewBox="0 0 16 16" aria-hidden className="h-4 w-4 shrink-0 overflow-visible">
      <circle data-part="ring" cx="8" cy="8" r="6.5" />
      <path data-part="tick" d="M5 8.3l2 2 4-4.5" />
    </svg>
  );
}

/**
 * The steps under the header. `live` while a turn works on them: the current step spins; with
 * nothing running it is only the next one.
 */
function RunTraySteps({ view, live }: { view: TaskChecklistView; live: boolean }) {
  const { t } = useTranslation('chat');
  const [showDone, setShowDone] = useState(false);
  const fresh = useFreshlyDone(view.entries);
  const { isVisible, moreAfter, currentId } = visibleSteps(view, showDone, fresh);

  return (
    <div data-slot="run-tray-steps">
      {view.done > 0 && (
        <button
          type="button"
          data-slot="run-tray-done"
          aria-expanded={showDone}
          onClick={() => setShowDone(!showDone)}
          className="flex w-full items-center gap-2.5 px-3 py-1 text-left"
        >
          <StepMark />
          <span key={view.done} data-slot="run-tray-done-count">{t('taskChecklist.doneCount', { count: view.done })}</span>
          {/* Beside the count, not in the header's control column: it opens the count, not the tray. */}
          <ChevronDown aria-hidden className={cn('-ml-1 h-3 w-3 transition-transform', showDone && 'rotate-180')} />
        </button>
      )}
      <ol>
        {view.entries.map((entry) => (
          <li
            key={entry.id}
            data-slot="run-tray-step"
            data-status={entry.id === currentId ? (live ? 'current' : 'next') : entry.status}
            data-fresh={fresh.has(entry.id) || undefined}
            data-visible={isVisible(entry)}
            className="grid"
          >
            <div className="min-h-0 overflow-hidden">
              <div className="flex items-center gap-2.5 px-3 py-1">
                <StepMark />
                <span data-slot="run-tray-step-text" className="min-w-0 truncate">{entry.content}</span>
                {moreAfter(entry) > 0 && (
                  <span data-slot="run-tray-more" className="ml-auto shrink-0 tabular-nums">{`+${moreAfter(entry)}`}</span>
                )}
                <span className="sr-only">{t(`taskChecklist.status.${entry.status}`)}</span>
              </div>
            </div>
          </li>
        ))}
      </ol>
      <div data-slot="run-tray-progress" aria-hidden>
        <i style={{ width: `${(view.done / view.total) * 100}%` }} />
      </div>
    </div>
  );
}

/**
 * The run tray above the composer (docs/fork/LAYOUT.md, "Dock"): what is happening now. Its header
 * names the step in progress, the elapsed time, the turn's live output tokens and Stop; under it
 * the checklist ticks steps off as the agent completes them: done ones fold into a count, the
 * current one spins, the next two wait. While only background work runs, a list with steps left
 * stays open under the background header. With nothing running it stays only while a checklist
 * has steps left, folded to one line. A tap on the header folds or unfolds the steps.
 *
 * It keeps the last content it showed while it animates out, and is in the composer's flow, so it
 * pushes the transcript up instead of covering it.
 */
export default function RunTray({ activity, sessionId = null, checklist = null, onAbort }: RunTrayProps) {
  const { t } = useTranslation('chat');
  const mode = modeOf(activity, checklist);
  const [last, setLast] = useState<TrayContent | null>(mode ? { mode, activity, checklist } : null);
  if (mode && (last?.mode !== mode || last.activity !== activity || last.checklist !== checklist)) {
    setLast({ mode, activity, checklist });
  }
  const content = mode ? { mode, activity, checklist } : last;
  const isExiting = !mode && last !== null;
  const [foldedByUser, setFoldedByUser] = useState<boolean | null>(null);
  const elapsedSeconds = useElapsedSeconds(content?.activity?.startedAt ?? null);
  const turnOutputTokens = useTurnOutputTokens(sessionId);

  useEffect(() => {
    if (!isExiting) return undefined;
    const timer = setTimeout(() => setLast(null), EXIT_ANIMATION_MS);
    return () => clearTimeout(timer);
  }, [isExiting]);

  if (!content) return null;

  const { label, detail } = HEADLINES[content.mode](content, t, elapsedSeconds);
  // Under background work too, while the list has steps left: a turn that ends with agents still
  // running leaves the tray in background mode, and its list was hidden exactly while the agents
  // were working through it. A finished list is not kept up by background work.
  const steps = content.mode === 'background' && content.checklist && content.checklist.done === content.checklist.total
    ? null
    : content.checklist;
  // Open while a turn works through its steps; one line once nothing runs, until asked.
  const folded = foldedByUser ?? content.mode === 'checklist';
  const showsTime = content.mode !== 'checklist';
  // [local] Only while a reply is streaming, and from its first token: the count belongs to the turn.
  const showsTokens = content.mode === 'turn' && turnOutputTokens !== null;
  const canStop = content.mode === 'turn' && Boolean(content.activity?.canInterrupt) && Boolean(onAbort);

  return (
    <div
      data-slot="run-tray"
      data-mode={content.mode}
      data-folded={steps ? folded : undefined}
      className={cn('pointer-events-auto', isExiting ? 'chat-activity-exit' : 'chat-activity-enter')}
    >
      <div className="chat-activity-tab relative min-w-0 rounded-b-none rounded-t-lg border border-b-0 border-border/50 bg-card text-xs">
        <ContinuousCorners />
        <div className="flex min-w-0 items-center gap-2 px-3">
          <button
            type="button"
            data-slot="run-tray-header"
            disabled={!steps}
            aria-expanded={steps ? !folded : undefined}
            onClick={() => setFoldedByUser(!folded)}
            className="flex h-8 min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
          >
            <StatusDot
              tone={content.mode === 'background' ? 'background' : 'alive'}
              className={cn('h-1.5 w-1.5 shrink-0', content.mode === 'background' ? 'bg-purple-500 dark:bg-purple-400' : 'bg-primary')}
              aria-hidden
            />
            {content.mode === 'checklist'
              ? <span className="min-w-0 shrink-0 font-medium">{label}</span>
              : <Shimmer className={cn(showsTokens || detail ? 'min-w-0 truncate' : 'shrink-0', 'font-medium')}>{label}</Shimmer>}
            {detail && <span className="min-w-0 truncate text-muted-foreground" title={detail}>{detail}</span>}
            {showsTime && <span className="shrink-0 tabular-nums text-muted-foreground/60">{formatElapsed(elapsedSeconds, t)}</span>}
            {showsTokens && (
              <span data-slot="activity-tokens" className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground/60">
                {`· ${formatOutputTokens(turnOutputTokens)}`}
              </span>
            )}
            {steps && <ChevronDown aria-hidden className={cn('ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', !folded && 'rotate-180')} />}
          </button>
          {canStop && (
            <button
              type="button"
              onClick={onAbort}
              className="-mr-1.5 flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-muted-foreground hover:text-destructive"
              aria-label={t('claudeStatus.stop', { defaultValue: 'Stop' })}
              data-slot="activity-stop"
            >
              <svg className="h-2.5 w-2.5 fill-current" viewBox="0 0 24 24" aria-hidden>
                <rect x="5" y="5" width="14" height="14" rx="2" />
              </svg>
              <kbd className="hidden rounded border border-border/60 px-1 text-[10px] text-muted-foreground/70 sm:inline-block">esc</kbd>
            </button>
          )}
        </div>
        {steps && (
          <div data-slot="run-tray-body" data-open={!folded} className="grid">
            <div className="min-h-0 overflow-hidden">
              <RunTraySteps view={steps} live={content.mode !== 'checklist'} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
