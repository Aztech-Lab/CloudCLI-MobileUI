import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, CircleAlert, CircleCheck, CircleDashed } from 'lucide-react';

import type { DiffLine, LiveTaskStatus, Project, SubagentActivity, SubagentInfo, ToolResult } from '@/shared/types';
import { cn } from '@/shared/utils';
import { SubagentTimeline } from '@/modules/chat/tools/SubagentTimeline';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { useDisclosure } from '@/modules/chat/context/TranscriptSessionContext';
import { StopTaskButton } from '@/modules/chat/tools/StopTaskButton';
import { TranscriptCard, TranscriptCardBody, TranscriptCardHeader, TranscriptCardInset } from '@/modules/chat/tools/TranscriptCard';
import { MarkdownContent } from '@/modules/chat/tools/ContentRenderers/MarkdownContent';
import { readBackgroundTaskId, resolveBackgroundTaskStatus } from '@/modules/chat/utils/backgroundTasks';
import { describeAgentMetrics, useAgentMetrics } from '@/modules/chat/hooks/useAgentMetrics';
import type { AgentMetricsSource } from '@/modules/chat/hooks/useAgentMetrics';

type SubagentPanelProps = {
  /** The spawning tool call's id: keys the card's open state across remounts. */
  toolId?: string;
  /** [local] When the spawning call was written: a running agent's time counts from it. */
  launchedAt?: string | number | Date;
  /** Raw tool input of the call that spawned the agent, used for the prompt. */
  toolInput: unknown;
  toolResult?: ToolResult | null;
  subagent?: SubagentInfo;
  /** The latest live word on a background agent, from the run's task events. */
  taskStatus?: LiveTaskStatus;
  activity?: SubagentActivity[];
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  selectedProject?: Project | null;
};

function parseToolInput(toolInput: unknown): Record<string, unknown> {
  if (typeof toolInput !== 'string') {
    return (toolInput as Record<string, unknown>) || {};
  }
  try {
    return JSON.parse(toolInput) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Unwraps the block-array shape agent results sometimes arrive in
 * (`[{ type: 'text', text }]`) so the answer renders as markdown rather than
 * as JSON.
 */
function readResultText(content: unknown): string {
  if (Array.isArray(content)) {
    return content
      .filter((part) => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'text')
      .map((part) => String((part as { text?: string }).text ?? ''))
      .join('\n\n');
  }

  const text = typeof content === 'string' ? content : content == null ? '' : JSON.stringify(content);
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) {
    try {
      return readResultText(JSON.parse(trimmed));
    } catch {
      return text;
    }
  }
  return text;
}

/**
 * [local] "· 1m 12s · ↓ 2.3k" beside the status, open or closed, as the CLI's
 * agent line has it. Its own component: the running time ticks every second
 * and the streamed count changes twice a second, which re-render this text
 * alone, not the whole card.
 */
function AgentMetrics(source: AgentMetricsSource) {
  const { t } = useTranslation('chat');
  const metrics = describeAgentMetrics(useAgentMetrics(source), t);
  return metrics ? (
    <span data-slot="agent-metrics" className="whitespace-nowrap tabular-nums text-muted-foreground">{`· ${metrics}`}</span>
  ) : null;
}

const STATUS_STYLES: Record<SubagentInfo['status'], string> = {
  running: 'text-purple-600 dark:text-purple-300',
  completed: 'text-muted-foreground',
  failed: 'text-red-600 dark:text-red-400',
  stopped: 'text-muted-foreground/70',
};

/**
 * Rendered by chat's MessageComponent for any tool call that spawned a
 * subagent — Claude's `Agent`/`Task` and Codex's `spawn_agent` both normalize
 * to the same shape, so both render through this one panel.
 *
 * The timeline is mounted only while the panel is open. The shared Collapsible
 * keeps its children mounted when closed, which for an agent that ran a
 * hundred tools would mean a hundred tool renderers on a collapsed row.
 */
export const SubagentPanel = memo(({
  toolInput,
  toolResult,
  subagent,
  taskStatus,
  activity,
  onFileOpen,
  createDiff,
  selectedProject,
  toolId,
  launchedAt,
}: SubagentPanelProps) => {
  // Collapsed by default: an agent is a summary of work, and its detail is
  // only wanted on demand.
  const isExporting = useIsExportingTranscript();
  const [isOpen, setIsOpen] = useDisclosure(toolId ? `agent:${toolId}` : undefined);
  const showTimeline = isOpen || isExporting;

  const parsedInput = useMemo(() => parseToolInput(toolInput), [toolInput]);
  const resultText = useMemo(() => readResultText(toolResult?.content), [toolResult?.content]);

  const entries = activity ?? [];
  // A background agent's tool result is only its launch acknowledgement — the
  // real answer arrives later as a task notification — so its arrival says
  // nothing about whether the agent finished. Treating it as an outcome marked
  // every background agent `completed` a second after it launched, which is
  // where the spinner went. Until the server reports one on `subagent` or the
  // live stream's task events say otherwise, an async launch is still
  // outstanding.
  const isAsyncAgentLaunch = Boolean(
    (toolResult?.toolUseResult as { isAsync?: boolean } | undefined)?.isAsync,
  );
  const status = resolveBackgroundTaskStatus(subagent?.status, taskStatus?.status)
    ?? (toolResult && !isAsyncAgentLaunch ? 'completed' : 'running');
  const toolCount = entries.filter((entry) => entry.kind === 'tool').length;
  // Claude names its agent presets (Explore, Plan); Codex has none, so the
  // neutral label carries and the assigned nickname shows alongside it.
  const label = subagent?.type ?? String(parsedInput.subagent_type ?? '');
  const nickname = subagent?.name && subagent.name !== subagent.type ? subagent.name : '';
  const description = subagent?.description ?? String(parsedInput.description ?? '');
  const prompt = String(parsedInput.prompt ?? '');
  // The id the agent's task events carry, as the background-tasks strip reads
  // it. Not `subagent.id`: for a Codex agent that is its thread, which no stop
  // request can address.
  const taskId = readBackgroundTaskId({ taskStatus, toolResult });

  const statusNode = status === 'running' ? (
    <>
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-purple-500 dark:bg-purple-400" />
      running
    </>
  ) : status === 'failed' ? (
    <>
      <CircleAlert className="h-3 w-3" />
      failed
    </>
  ) : status === 'stopped' ? (
    // Neither a spinner nor a check mark: the agent never reported and
    // the process it ran in is gone, so there is no outcome to draw.
    <span title="The run ended before this agent reported back" className="flex items-center gap-1">
      <CircleDashed className="h-3 w-3" />
      no result
    </span>
  ) : (
    <>
      <CircleCheck className="h-3 w-3" />
      {toolCount > 0 ? `${toolCount} ${toolCount === 1 ? 'tool' : 'tools'}` : 'done'}
    </>
  );

  return (
    <TranscriptCard className="my-1">
      <TranscriptCardHeader
        open={isOpen}
        onToggle={() => setIsOpen((previous) => !previous)}
        icon={<Bot className="h-3.5 w-3.5 text-purple-500 dark:text-purple-400" />}
        label={(
          <>
            {label || 'Agent'}
            {nickname && (
              <span className="ml-1.5 rounded bg-muted px-1 text-[10px] font-normal text-muted-foreground/70">{nickname}</span>
            )}
          </>
        )}
        description={description}
        status={(
          <span className={cn('flex items-center gap-1', STATUS_STYLES[status])}>
            {statusNode}
            <AgentMetrics
              toolId={toolId}
              launchedAt={launchedAt}
              running={status === 'running'}
              subagent={subagent}
              taskStatus={taskStatus}
            />
          </span>
        )}
        actions={status === 'running' && taskId && !isExporting ? <StopTaskButton taskId={taskId} kind="agent" /> : undefined}
      />

      {showTimeline && (
        <TranscriptCardBody className="space-y-2 px-2.5 py-2 text-xs">
          {subagent?.model && (
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground/50">{subagent.model}</div>
          )}

          {prompt && (
            <TranscriptCardInset label="Task" className="text-muted-foreground">
              <div className="line-clamp-6 whitespace-pre-wrap break-words">{prompt}</div>
            </TranscriptCardInset>
          )}

          <SubagentTimeline
            activity={entries}
            activityCount={subagent?.activityCount}
            onFileOpen={onFileOpen}
            createDiff={createDiff}
            selectedProject={selectedProject}
          />

          {resultText && (
            <TranscriptCardInset label="Result" className="bg-muted/30">
              <MarkdownContent content={resultText} className="prose prose-sm max-w-none dark:prose-invert" />
            </TranscriptCardInset>
          )}
        </TranscriptCardBody>
      )}
    </TranscriptCard>
  );
});
SubagentPanel.displayName = 'SubagentPanel';
