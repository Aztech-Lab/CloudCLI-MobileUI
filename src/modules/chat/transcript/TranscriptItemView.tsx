import type { ReactNode } from 'react';

import type { ChatMessage, ClaudePermissionSuggestion, DiffLine, LLMProvider, PermissionGrantResult, Project } from '@/shared/types';
import ActivityBlock from '@/modules/chat/transcript/ActivityBlock';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import TurnEnd from '@/modules/chat/transcript/TurnEnd';
import { visitItem } from '@/modules/chat/utils/transcriptTurns';
import type { TranscriptItem } from '@/modules/chat/utils/transcriptTurns';

export type TranscriptItemViewProps = {
  item: TranscriptItem;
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
  onEditMessage?: (message: ChatMessage) => void;
  onForkFromMessage?: (message: ChatMessage) => void;
};

/**
 * One item of the transcript (utils/transcriptTurns.ts) drawn by its kind: a message, an
 * activity or a turn end. Shared by the pane's rows (TranscriptRow) and the export document.
 */
export function TranscriptItemView({ item, onEditMessage, onForkFromMessage, ...shared }: TranscriptItemViewProps) {
  return visitItem<ReactNode>(item, {
    message: ({ message, prev }) => (
      <MessageComponent
        message={message}
        prevMessage={prev}
        onEditMessage={onEditMessage}
        onForkFromMessage={onForkFromMessage}
        {...shared}
      />
    ),
    activity: (activity) => <ActivityBlock item={activity} {...shared} />,
    'turn-end': (end) => (
      <TurnEnd item={end} onFileOpen={shared.onFileOpen} selectedProject={shared.selectedProject} provider={shared.provider} />
    ),
  });
}
