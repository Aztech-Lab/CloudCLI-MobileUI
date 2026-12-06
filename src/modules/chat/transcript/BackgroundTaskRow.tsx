import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { X } from 'lucide-react';

import type { BackgroundTaskSummary, ChatMessage } from '@/shared/types';
import { cn } from '@/shared/utils';
import { StatusDot } from '@/shared/ui';
import { useToolCardActions } from '@/modules/chat/context/ToolCardActionsContext';
import { pickAgentOutputTokens } from '@/modules/chat/hooks/useAgentMetrics';
import { useAgentOutputTokens } from '@/modules/chat/hooks/useLiveTokens';
import { formatOutputTokens } from '@/modules/chat/utils/liveMetrics';
import { describeWorkflowAgent, findCurrentWorkflowAgent } from '@/modules/chat/utils/backgroundTasks';
import type { StripTask } from '@/modules/chat/utils/backgroundTasksStrip';
import { parseToolPayload } from '@/modules/chat/utils/messageTransforms';
import { parseWorkflowMeta } from '@/modules/chat/utils/workflowScriptMeta';

/** What a task is, as its chip names it. */
const KIND_LABELS = {
  workflow: { key: 'workflow.title', fallback: 'Workflow' },
  command: { key: 'workflow.backgroundCommand', fallback: 'Command' },
  monitor: { key: 'workflow.backgroundMonitor', fallback: 'Monitor' },
  agent: { key: 'workflow.backgroundAgent', fallback: 'Agent' },
} as const;
type Kind = keyof typeof KIND_LABELS;

/** A launch row's kind by the tool that launched it; anything else launched an agent. */
const KIND_BY_TOOL: Record<string, Kind> = { Workflow: 'workflow', Bash: 'command', Monitor: 'monitor' };
/** A mapped task's kind by the SDK's task type; anything else is an agent. */
const KIND_BY_TASK_TYPE: Record<string, Kind> = { local_workflow: 'workflow', local_bash: 'command' };

const kindLabel = (kind: Kind, t: TFunction): string => t(KIND_LABELS[kind].key, KIND_LABELS[kind].fallback);

/** [local] The launch row of a running agent (not a workflow or a command), whose output tokens its chip shows. */
const readAgentLaunchRow = (entry: StripTask): ChatMessage | undefined => (
  entry.source === 'row' && !KIND_BY_TOOL[entry.message.toolName ?? ''] ? entry.message : undefined
);

/** [local] A running agent's output tokens so far, as its card shows them; null for any other task. */
function useAgentChipTokens(entry: StripTask, sessionId: string | null): number | null {
  const agentRow = readAgentLaunchRow(entry);
  const streamed = useAgentOutputTokens(sessionId, agentRow?.toolId);
  return agentRow ? pickAgentOutputTokens(true, streamed, agentRow.subagent?.outputTokens) : null;
}

/** The one-line description the launch was given, as the card reads it. */
function readLaunchDescription(message: ChatMessage): string {
  if (message.workflow?.description) {
    return message.workflow.description;
  }
  const input = parseToolPayload(message.toolInput);
  const { description, script } = input && typeof input === 'object'
    ? (input as { description?: unknown; script?: unknown })
    : { description: undefined, script: undefined };
  if (typeof description === 'string' && description) {
    return description;
  }
  // The CLI sets a workflow's description in the script's `meta` header, not
  // in the tool input, and reports it back as the run's first summary.
  return typeof script === 'string' ? parseWorkflowMeta(script).description ?? '' : '';
}

/** What one running task's chip says, and what clicking it does. */
type ChipSpec = {
  kind: string;
  name: string;
  progress: string;
  title: string;
  /** Undefined for a chip with nothing to open: it is drawn as a plain label. */
  onClick: (() => void) | undefined;
};

/** A launch row's chip: its kind, its name, and how far it has got. Clicking it reveals the row. */
function describeLaunchRow(message: ChatMessage, t: TFunction, onReveal: (message: ChatMessage) => void): ChipSpec {
  const live = message.taskStatus;
  const name = message.toolName === 'Workflow'
    ? message.workflow?.name || live?.workflowName || ''
    : message.subagent?.description || live?.description || '';
  const kind = kindLabel(KIND_BY_TOOL[message.toolName ?? ''] ?? 'agent', t);

  // A workflow reports on each agent it spawned — "2/6 agents · audit:sidebar"
  // says how many have finished and the one it is on. Short of that, its own
  // summary, unless it merely restates the launch's description (a workflow's
  // progress opens with it) or the chip's name — that says nothing new and it
  // is long. An agent reports only what it has spent. The history-loaded agent
  // counts stand in for a workflow the live stream has not described yet.
  let agentsProgress = '';
  if (live?.agents?.length) {
    const finished = live.agents.filter((agent) => agent.state === 'done' || agent.state === 'failed').length;
    const current = findCurrentWorkflowAgent(live.agents);
    agentsProgress = t('workflow.agentsProgress', { finished, count: live.agents.length, defaultValue_one: '{{finished}}/{{count}} agent', defaultValue_other: '{{finished}}/{{count}} agents' });
    if (current) {
      agentsProgress += ` · ${describeWorkflowAgent(current)}`;
    }
  }
  const description = readLaunchDescription(message);
  const summary = live?.summary && live.summary !== description && live.summary !== name ? live.summary : '';
  const progress = agentsProgress
    || summary
    || (live?.usage ? `${live.usage.toolUses} ${live.usage.toolUses === 1 ? 'tool' : 'tools'}` : '')
    || (message.workflow && message.workflow.agentCounts.total > 0
      ? `${message.workflow.agentCounts.completed + message.workflow.agentCounts.failed}/${message.workflow.agentCounts.total}`
      : '');

  return { kind, name, progress, title: [kind, name, progress].filter(Boolean).join(' · '), onClick: () => onReveal(message) };
}

/**
 * A mapped task's chip. Clicking it loads the transcript that holds its row —
 * unless one of the session's agents launched it: its row is in that agent's
 * transcript, so no page of this one will ever hold it.
 */
function describeMappedTask(task: BackgroundTaskSummary, t: TFunction, onLoadAll: () => void): ChipSpec {
  const kind = kindLabel(KIND_BY_TASK_TYPE[task.taskType] ?? 'agent', t);
  const name = task.workflowName ?? task.description;
  const hint = task.nested
    ? t('workflow.taskOfAgent', 'Launched by one of this session\'s agents')
    : t('workflow.taskRowNotLoaded', 'Launched earlier in this conversation; click to load it');
  return {
    kind,
    name,
    progress: '',
    title: `${[kind, name].filter(Boolean).join(' · ')} · ${hint}`,
    onClick: task.nested ? undefined : onLoadAll,
  };
}

/**
 * Coarse pointers get 44px targets in the multi-task strip without a bigger look: the chip and its
 * ✕ keep the desktop size, and an invisible extension takes the touch (`touch-target`, index.css).
 */
const TOUCH_TARGET = 'touch-target';

type BackgroundTaskRowProps = {
  entry: StripTask;
  /** [local] The session the task belongs to, whose streamed agent counts the chip reads. */
  sessionId: string | null;
  onReveal: (message: ChatMessage) => void;
  onLoadAll: () => void;
  /** Sized for touch: the rows of the multi-task strip. The one-task strip keeps its compact chip. */
  touchSized: boolean;
};

/**
 * One running task: its chip and, when it can be stopped from here, its ✕,
 * which stops through the same `stopTask` action as the agent and workflow
 * cards (ToolCardActionsContext).
 */
export function BackgroundTaskRow({ entry, sessionId, onReveal, onLoadAll, touchSized }: BackgroundTaskRowProps) {
  const { t } = useTranslation();
  const { stopTask } = useToolCardActions();
  const { stopTaskId } = entry;
  const { kind, name, progress, title, onClick } = entry.source === 'row'
    ? describeLaunchRow(entry.message, t, onReveal)
    : describeMappedTask(entry.task, t, onLoadAll);
  const outputTokens = useAgentChipTokens(entry, sessionId);
  const tokens = outputTokens ? formatOutputTokens(outputTokens) : '';
  const chipTitle = [title, tokens].filter(Boolean).join(' · ');
  const chipClassName = cn('flex min-w-0 max-w-xs items-center gap-1.5 rounded px-1.5 py-0.5', touchSized && TOUCH_TARGET);
  const label = (
    <>
      <StatusDot tone="background" className="h-1.5 w-1.5 flex-shrink-0 bg-purple-500 dark:bg-purple-400" />
      <span data-slot="bg-task-kind" className="flex-shrink-0 font-medium text-foreground">{kind}</span>
      {name && <span className="min-w-0 truncate">{name}</span>}
      {progress && <span className="min-w-0 truncate text-muted-foreground/70">· {progress}</span>}
      {/* [local] The name and progress give way first: the count never truncates. */}
      {tokens && (
        <span data-slot="bg-task-tokens" className="flex-shrink-0 whitespace-nowrap tabular-nums text-muted-foreground/70">{`· ${tokens}`}</span>
      )}
    </>
  );

  return (
    <span className="flex min-w-0 max-w-full items-center">
      {onClick ? (
        <button type="button" onClick={onClick} title={chipTitle} className={cn(chipClassName, 'hover:bg-muted hover:text-foreground')}>
          {label}
        </button>
      ) : (
        <span title={chipTitle} className={chipClassName}>{label}</span>
      )}
      {stopTask && stopTaskId && (
        <button
          type="button"
          onClick={() => stopTask(stopTaskId)}
          aria-label={t('workflow.stopTask', 'Stop')}
          title={t('workflow.stopTask', 'Stop')}
          className={cn('flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted hover:text-destructive', touchSized && TOUCH_TARGET)}
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}
