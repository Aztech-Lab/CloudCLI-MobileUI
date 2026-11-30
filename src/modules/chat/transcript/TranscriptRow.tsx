import { memo } from 'react';

import type { ChatMessage, ClaudePermissionSuggestion, DiffLine, LLMProvider, PermissionGrantResult, Project } from '@/shared/types';
import type { LazyRowObserver } from '@/modules/chat/hooks/useLazyRowObserver';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';
import { isToolGroupItem } from '@/modules/chat/utils/toolGrouping';
import type { MessageListItem } from '@/modules/chat/utils/toolGrouping';
import LazyMessageRow from '@/modules/chat/transcript/LazyMessageRow';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import ToolGroupContainer from '@/modules/chat/transcript/ToolGroupContainer';

type TranscriptRowProps = {
  item: MessageListItem;
  prevMessage: ChatMessage | null;
  lazyRows: LazyRowObserver | null;
  /** Mount the content on the first commit (rows near the tail), so the first scroll to the bottom measures real heights. */
  initiallyNearViewport: boolean;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission?: (suggestion: ClaudePermissionSuggestion) => PermissionGrantResult | null | undefined;
  showRawParameters?: boolean;
  showThinking?: boolean;
  /** Thinking blocks start open (the autoExpandThinking preference). */
  autoExpandThinking?: boolean;
  selectedProject?: Project | null;
  provider: LLMProvider | string;
  onEditMessage?: (message: ChatMessage) => void;
  onForkFromMessage?: (message: ChatMessage) => void;
};

/**
 * Keys for the rows inside a collapsed tool group. They only have to be unique
 * among that group's own rows (ToolGroupContainer disambiguates repeats), so
 * they do not depend on the pane's per-render key map, and being a module
 * function the prop keeps its identity, which lets memo(ToolGroupContainer)
 * skip a group on a stream tick that did not touch it.
 */
const getGroupedMessageKey = (message: ChatMessage): string =>
  getIntrinsicMessageKey(message) ?? 'message-generated';

/**
 * One row of the transcript: a lazily mounted box holding either a collapsed
 * run of tool calls or a single message.
 *
 * Memoized as a whole. Every prop is a row's own data or a pane-wide value
 * that keeps its identity across a stream tick, so a tick re-renders only the
 * rows it changed. Building the row inline in the pane handed LazyMessageRow
 * fresh `children` on every tick, which re-rendered every loaded row.
 */
function TranscriptRow({ item, prevMessage, lazyRows, initiallyNearViewport, onEditMessage, onForkFromMessage, ...shared }: TranscriptRowProps) {
  if (isToolGroupItem(item)) {
    return (
      <LazyMessageRow lazyRows={lazyRows} timestamp={item.timestamp} initiallyNearViewport={initiallyNearViewport}>
        <ToolGroupContainer group={item} prevMessage={prevMessage} getMessageKey={getGroupedMessageKey} {...shared} />
      </LazyMessageRow>
    );
  }

  return (
    <LazyMessageRow
      lazyRows={lazyRows}
      timestamp={item.timestamp}
      initiallyNearViewport={initiallyNearViewport}
      // A side question's answer is the bottom half of the aside its question
      // row starts, so the list's gap goes.
      className={item.sideQuestion && item.type === 'assistant' ? '!mt-0' : undefined}
    >
      <MessageComponent
        message={item}
        prevMessage={prevMessage}
        onEditMessage={onEditMessage}
        onForkFromMessage={onForkFromMessage}
        {...shared}
      />
    </LazyMessageRow>
  );
}

export default memo(TranscriptRow);
