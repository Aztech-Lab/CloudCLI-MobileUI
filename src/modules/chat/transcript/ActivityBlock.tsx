import { memo, useMemo } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  Brain,
  ChevronRight,
  FilePlus2,
  FileText,
  Globe,
  ListChecks,
  LoaderCircle,
  Pencil,
  Search,
  SquareTerminal,
  Wrench,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import type { ChatMessage, ClaudePermissionSuggestion, DiffLine, LLMProvider, PermissionGrantResult, Project } from '@/shared/types';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { useDisclosure } from '@/modules/chat/context/TranscriptSessionContext';
import { DiffStatsBadge } from '@/modules/chat/tools/DiffStatsBadge';
import { MoveToBackgroundButton } from '@/modules/chat/tools/MoveToBackgroundButton';
import { TranscriptCard, TranscriptCardRows } from '@/modules/chat/tools/TranscriptCard';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import ToolImages from '@/modules/chat/transcript/ToolImages';

/** A collapsed run's glimpse holds this many tiles at most, the last "+N" when there are more pictures: one line on a 466px screen. */
const COLLAPSED_IMAGE_LIMIT = 4;
import { isRunningForegroundShell } from '@/modules/chat/utils/backgroundTasks';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';
import type { ActivityCall, ActivityItem, ActivityVerb, FileChange, VerbCount } from '@/modules/chat/utils/transcriptTurns';

type ActivityBlockProps = {
  item: ActivityItem;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission?: (suggestion: ClaudePermissionSuggestion) => PermissionGrantResult | null | undefined;
  showRawParameters?: boolean;
  showThinking?: boolean;
  /** [local] Thinking blocks start open (the autoExpandThinking preference). */
  autoExpandThinking?: boolean;
  selectedProject?: Project | null;
  provider: LLMProvider | string;
};

const VERB_ICONS: Record<ActivityVerb, LucideIcon> = {
  thought: Brain,
  read: FileText,
  searched: Search,
  fetched: Globe,
  ran: SquareTerminal,
  edited: Pencil,
  wrote: FilePlus2,
  checklist: ListChecks,
  used: Wrench,
};

const EDIT_ICONS: Record<FileChange['kind'], LucideIcon> = { edit: Pencil, new: FilePlus2 };

/** Targets that are words (a thought's first line, a checklist step), not machine text. */
const PROSE_TARGETS: ReadonlySet<ActivityVerb> = new Set(['thought', 'checklist']);

/** Verbs whose live line says what is happening without naming a target ("Updating checklist…"). */
const UNTARGETED_WHILE_LIVE: ReadonlySet<ActivityVerb> = new Set(['thought', 'checklist']);

const withSeconds = (label: string, seconds: number | undefined): string => (seconds ? `${label} ${seconds}s` : label);

/** A line's words: what to call it, and what it worked on. */
type Line = { verb: ActivityVerb; label: string; target?: string };

const callLine = (t: TFunction, { verb, target, seconds }: ActivityCall): Line => ({
  verb,
  label: withSeconds(t(`activity.${verb}.call`), seconds),
  target,
});

const countsLine = (t: TFunction, counts: VerbCount[]): Line => ({
  verb: counts[0].verb,
  label: counts.map(({ verb, count, seconds }) => withSeconds(t(`activity.${verb}.count`, { count }), seconds)).join(' · '),
});

/** The collapsed line's words: the call in progress while live, else the summary. */
function lineOf(t: TFunction, { current, summary }: ActivityItem): Line {
  if (current) {
    const { verb, target } = current.call;
    const named = target && !UNTARGETED_WHILE_LIVE.has(verb);
    return named
      ? { verb, label: t(`activity.${verb}.now`), target: `${target}…` }
      : { verb, label: `${t(`activity.${verb}.now`)}…` };
  }
  return summary.kind === 'call' ? callLine(t, summary.call) : countsLine(t, summary.counts);
}

const basename = (filePath: string): string => filePath.split(/[\\/]/).pop() || filePath;

/** Keys for the expanded rows: unique among this block's rows, repeats numbered by occurrence. */
function rowKeys(rows: ChatMessage[]): string[] {
  const occurrences = new Map<string, number>();
  return rows.map((message) => {
    const key = getIntrinsicMessageKey(message) ?? 'message-generated';
    const seen = occurrences.get(key) ?? 0;
    occurrences.set(key, seen + 1);
    return seen === 0 ? key : `${key}__${seen}`;
  });
}

/**
 * One activity of a turn (docs/fork/LAYOUT.md, "Activity"): a run of tool calls, thinking and
 * checklist updates between two prose segments, drawn as one muted line. Collapsed, the line
 * says what was done and the files the run changed stay listed under it, each opening its diff,
 * with the pictures its tools returned as thumbnails below them;
 * expanded, the run's calls are their own rows again, each opening to its detail. While the run
 * is the live end of a turn, the line names the call in progress. An export is always expanded.
 */
function ActivityBlock({
  item,
  createDiff,
  onFileOpen,
  onShowSettings,
  onGrantToolPermission,
  showRawParameters,
  showThinking,
  autoExpandThinking,
  selectedProject,
  provider,
}: ActivityBlockProps) {
  const { t } = useTranslation('chat');
  const isExporting = useIsExportingTranscript();
  const first = item.rows[0];
  // The autoExpandThinking preference opens a run that holds thinking, so the thinking shows.
  const [isExpanded, setIsExpanded] = useDisclosure(
    `activity:${first.toolId ?? String(first.timestamp)}`,
    Boolean(autoExpandThinking) && item.rows.some((row) => row.isThinking),
  );
  const isOpen = isExpanded || isExporting;
  const line = lineOf(t, item);
  const Icon = item.current ? LoaderCircle : VERB_ICONS[line.verb];
  const keys = useMemo(() => rowKeys(item.rows), [item.rows]);
  const movable = item.current && isRunningForegroundShell(item.current.row) ? item.current.row.toolId : undefined;

  return (
    <div
      className="chat-message activity px-3 sm:px-0"
      data-slot="activity"
      data-state={isOpen ? 'open' : 'closed'}
      data-live={item.live || undefined}
      data-message-timestamp={item.timestamp || undefined}
    >
      <button
        type="button"
        data-slot="activity-summary"
        aria-expanded={isOpen}
        onClick={() => setIsExpanded((open) => !open)}
        className="flex w-full min-w-0 items-center gap-1.5 py-1 text-left text-[13px] leading-5 text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRight data-slot="activity-chevron" aria-hidden className={`h-3.5 w-3.5 flex-shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
        <Icon data-slot="activity-icon" aria-hidden className={`h-3.5 w-3.5 flex-shrink-0 ${item.current ? 'motion-safe:animate-spin' : ''}`} />
        <span data-slot="activity-text" className="min-w-0 truncate">
          <span data-slot="activity-label">{line.label}</span>
          {line.target && (
            <span data-slot="activity-target" className={PROSE_TARGETS.has(line.verb) ? '' : 'font-mono'}>
              {' '}{line.target}
            </span>
          )}
          {item.failed > 0 && (
            <span data-slot="activity-failed" className="text-red-600 dark:text-red-400">
              {' · '}{t('activity.failed', { count: item.failed })}
            </span>
          )}
        </span>
      </button>

      {!isOpen && item.edits.length > 0 && (
        <ul data-slot="activity-edits" className="pl-5">
          {item.edits.map((edit) => {
            const EditIcon = EDIT_ICONS[edit.kind];
            return (
              <li key={edit.path}>
                <button
                  type="button"
                  data-slot="activity-edit"
                  data-kind={edit.kind}
                  title={edit.path}
                  onClick={() => onFileOpen?.(edit.path, edit.diff)}
                  className="flex w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-[13px] leading-5 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <EditIcon data-slot="activity-edit-icon" aria-hidden className="h-3.5 w-3.5 flex-shrink-0" />
                  <span data-slot="activity-edit-name" className="min-w-0 truncate font-mono">{basename(edit.path)}</span>
                  <DiffStatsBadge stats={edit} className="flex-shrink-0" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {!isOpen && item.images.length > 0 && (
        <ToolImages images={item.images} className="pl-5" layout="strip" limit={COLLAPSED_IMAGE_LIMIT} onMore={() => setIsExpanded(true)} />
      )}

      {!isOpen && movable && <div className="pl-5"><MoveToBackgroundButton toolId={movable} /></div>}

      {isOpen && (
        <div data-slot="activity-rows" className="mt-1">
          <TranscriptCard>
            <TranscriptCardRows>
              {item.rows.map((message, index) => (
                <MessageComponent
                  key={keys[index]}
                  message={message}
                  prevMessage={index > 0 ? item.rows[index - 1] : item.before}
                  createDiff={createDiff}
                  onFileOpen={onFileOpen}
                  onShowSettings={onShowSettings}
                  onGrantToolPermission={onGrantToolPermission}
                  showRawParameters={showRawParameters}
                  showThinking={showThinking}
                  // A block of one thinking opens straight to the thought.
                  autoExpandThinking={autoExpandThinking || item.rows.length === 1}
                  selectedProject={selectedProject}
                  provider={provider}
                />
              ))}
            </TranscriptCardRows>
          </TranscriptCard>
        </div>
      )}
    </div>
  );
}

/**
 * Memoized for the stream ticks that do not touch this run: the projection reuses the item
 * while its rows are unchanged, and every other prop is pane-wide and keeps its identity.
 */
export default memo(ActivityBlock);
