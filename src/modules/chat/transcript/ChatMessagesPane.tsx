import { useTranslation } from 'react-i18next';
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Dispatch, RefObject, SetStateAction } from 'react';

import type { ChatMessage,
  Project,
  ProjectSession,
  LLMProvider,
  ProviderModelActions,
  ProviderModelsDefinition } from '@/shared/types';
import { transcriptRowKeys } from '@/modules/chat/utils/messageKeys';
import { groupConsecutiveTools, isToolGroupItem } from '@/modules/chat/utils/toolGrouping';
import { useLazyRowObserver } from '@/modules/chat/hooks/useLazyRowObserver';
import ProviderSelectionEmptyState from '@/modules/chat/transcript/ProviderSelectionEmptyState';
import TranscriptRow from '@/modules/chat/transcript/TranscriptRow';
import LoadAllMessagesOverlay from '@/modules/chat/transcript/LoadAllMessagesOverlay';
import ChatExportMenu from '@/modules/chat/transcript/ChatExportMenu';
import { ContextMeter } from '@/modules/chat/transcript/ContextMeter';
import { useHeaderToolsSlot } from '@/shared/context/HeaderToolsContext';

/**
 * [local] The cross-fade when the pane changes from one session to another (docs/fork/TRANSCRIPT.md,
 * "Switching sessions"): opacity only, so the scrollable area never changes under the follower;
 * the curve is the one iOS animates its own sheets and transitions with.
 */
const SESSION_FADE_KEYFRAMES: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];
const SESSION_FADE_TIMING: KeyframeAnimationOptions = { duration: 220, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' };

/**
 * Fades the rows in when they are the first rows of a session other than the one shown before;
 * not on the first session the pane shows, nor on a new chat getting its id mid-run.
 */
function useSessionCrossFade(rows: RefObject<HTMLDivElement>, sessionId: string | null, hasRows: boolean) {
  const shownSessionRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!sessionId) {
      shownSessionRef.current = null;
      return;
    }
    if (!hasRows || shownSessionRef.current === sessionId) return;
    const previous = shownSessionRef.current;
    shownSessionRef.current = sessionId;
    if (previous === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    rows.current?.animate(SESSION_FADE_KEYFRAMES, SESSION_FADE_TIMING);
  }, [hasRows, rows, sessionId]);
}

type ChatMessagesPaneProps = {
  scrollContainerRef: RefObject<HTMLDivElement>;
  onWheel: () => void;
  onTouchMove: () => void;
  isLoadingSessionMessages: boolean;
  /** True while the viewed session has an active provider run in flight. */
  isProcessing?: boolean;
  chatMessages: ChatMessage[];
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  provider: LLMProvider;
  setProvider: (provider: LLMProvider) => void;
  textareaRef: RefObject<HTMLTextAreaElement>;
  providerModels: Record<LLMProvider, string>;
  setProviderModel: (provider: LLMProvider, model: string) => void;
  providerModelCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>;
  providerModelActions: ProviderModelActions;
  providerModelsLoading: boolean;
  tasksEnabled: boolean;
  isTaskMasterInstalled: boolean | null;
  onShowAllTasks?: (() => void) | null;
  setInput: Dispatch<SetStateAction<string>>;
  isLoadingMoreMessages: boolean;
  hasMoreMessages: boolean;
  totalMessages: number;
  sessionMessagesCount: number;
  visibleMessages: ChatMessage[];
  loadAllMessages: () => void;
  allMessagesLoaded: boolean;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  showLoadAllOverlay: boolean;
  createDiff: any;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  showRawParameters?: boolean;
  showThinking?: boolean;
  /** [local] Thinking blocks start open (the autoExpandThinking preference). */
  autoExpandThinking?: boolean;
  selectedProject: Project;
  /** Loads an already-sent message back into the composer; absent when the provider cannot re-run from a point. */
  onEditMessage?: (message: ChatMessage) => void;
  /** Branches the conversation into a new session ending at a message. */
  onForkFromMessage?: (message: ChatMessage) => void;
  /** Fetches the whole transcript for an export, which otherwise only sees the loaded page. */
  onLoadFullTranscript?: () => Promise<ChatMessage[]>;
  /** [local] The viewed session's token budget, for the context meter in the header. */
  tokenBudget?: unknown;
};

/**
 * Rendered by chat's ChatInterface as the scrolling transcript: the message
 * list and tool groups, the export menu, the provider empty state and the
 * load-all-history overlay.
 */
function ChatMessagesPane({
  scrollContainerRef,
  onWheel,
  onTouchMove,
  isLoadingSessionMessages,
  isProcessing = false,
  chatMessages,
  selectedSession,
  currentSessionId,
  provider,
  setProvider,
  textareaRef,
  providerModels,
  setProviderModel,
  providerModelCatalog,
  providerModelActions,
  providerModelsLoading,
  tasksEnabled,
  isTaskMasterInstalled,
  onShowAllTasks,
  setInput,
  isLoadingMoreMessages,
  hasMoreMessages,
  totalMessages,
  sessionMessagesCount,
  visibleMessages,
  loadAllMessages,
  allMessagesLoaded,
  isLoadingAllMessages,
  loadAllJustFinished,
  showLoadAllOverlay,
  createDiff,
  onEditMessage,
  onForkFromMessage,
  onLoadFullTranscript,
  onFileOpen,
  onShowSettings,
  onGrantToolPermission,
  showRawParameters,
  showThinking,
  autoExpandThinking,
  selectedProject,
  tokenBudget,
}: ChatMessagesPaneProps) {
  const { t } = useTranslation('chat');
  const lazyRows = useLazyRowObserver(scrollContainerRef);
  const groupedVisibleMessages = useMemo(
    () => groupConsecutiveTools(visibleMessages, Boolean(showThinking)),
    [visibleMessages, showThinking],
  );

  const rowKeys = useMemo(() => transcriptRowKeys(groupedVisibleMessages), [groupedVisibleMessages]);

  const rowContext = {
    createDiff,
    onFileOpen,
    onShowSettings,
    onGrantToolPermission,
    showRawParameters,
    showThinking,
    autoExpandThinking,
    selectedProject,
    provider,
    onEditMessage,
    onForkFromMessage,
  };

  const rowsRef = useRef<HTMLDivElement>(null);
  useSessionCrossFade(rowsRef, selectedSession?.id ?? null, chatMessages.length > 0);

  // [local] The session's tools live in the header (docs/fork/LAYOUT.md): they describe the
  // session, so they sit beside its title instead of floating over the transcript.
  const headerTools = useHeaderToolsSlot();

  return (
    <div
      ref={scrollContainerRef}
      onWheel={onWheel}
      onTouchMove={onTouchMove}
      className="chat-messages-pane relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-3 pt-3 sm:pb-4 sm:pt-4"
    >
      {chatMessages.length > 0 && headerTools && createPortal(
        <>
          <ContextMeter budget={tokenBudget} />
          <div data-slot="transcript-export">
            <ChatExportMenu
              messages={chatMessages}
              sessionTitle={selectedSession?.summary || selectedSession?.title}
              provider={provider}
              selectedProject={selectedProject}
              createDiff={createDiff}
              onLoadFullTranscript={onLoadFullTranscript}
            />
          </div>
        </>,
        headerTools,
      )}
      {/* The rows: a send's glide (utils/sendFlight.ts) finds the rows above the new one here.
          [local] Empty, they fill the pane as a column, so the new-session and continue states
          can centre in it (their h-full had no height to resolve against). */}
      <div ref={rowsRef} data-slot="transcript-rows" className={`chat-content-width mx-auto w-full space-y-3 px-2 sm:space-y-4 sm:px-4 ${
        chatMessages.length > 0 ? '' : 'flex min-h-full flex-col'
      }`}>
      {(isLoadingSessionMessages || isProcessing) && chatMessages.length === 0 ? (
        <div data-slot="session-loading" className="mt-8 text-center text-gray-500 dark:text-gray-400">
          <div className="flex items-center justify-center space-x-2">
            <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
            <p>{t('session.loading.sessionMessages')}</p>
          </div>
        </div>
      ) : chatMessages.length === 0 ? (
        <ProviderSelectionEmptyState
          selectedSession={selectedSession}
          currentSessionId={currentSessionId}
          provider={provider}
          setProvider={setProvider}
          textareaRef={textareaRef}
          providerModels={providerModels}
          setProviderModel={setProviderModel}
          providerModelCatalog={providerModelCatalog}
          providerModelActions={providerModelActions}
          providerModelsLoading={providerModelsLoading}
          tasksEnabled={tasksEnabled}
          isTaskMasterInstalled={isTaskMasterInstalled}
          onShowAllTasks={onShowAllTasks}
          setInput={setInput}
        />
      ) : (
        <>
          {/* Loading indicator for older messages (hide when load-all is active) */}
          {isLoadingMoreMessages && !isLoadingAllMessages && !allMessagesLoaded && (
            <div data-slot="history-status" data-state="loading" className="py-3 text-center text-gray-500 dark:text-gray-400">
              <div className="flex items-center justify-center space-x-2">
                <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
                <p className="text-sm">{t('session.loading.olderMessages')}</p>
              </div>
            </div>
          )}

          {/* Indicator showing there are more messages to load (hide when all loaded) */}
          {hasMoreMessages && !isLoadingMoreMessages && !allMessagesLoaded && (
            <div data-slot="history-status" data-state="more" className="border-b border-gray-200 py-2 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
              {totalMessages > 0 && (
                <span>
                  {t('session.messages.showingOf', { shown: sessionMessagesCount, total: totalMessages })}{' '}
                  <span className="text-xs">{t('session.messages.scrollToLoad')}</span>
                </span>
              )}
            </div>
          )}

          <LoadAllMessagesOverlay
            showLoadAllOverlay={showLoadAllOverlay}
            isLoadingAllMessages={isLoadingAllMessages}
            loadAllJustFinished={loadAllJustFinished}
            totalMessages={totalMessages}
            onLoadAllMessages={loadAllMessages}
          />

          {(() => {
            let prevMessage: ChatMessage | null = null;

            return groupedVisibleMessages.map((item, index) => {
              const rowPrevMessage = prevMessage;
              prevMessage = isToolGroupItem(item) ? item.messages[item.messages.length - 1] || prevMessage : item;
              return (
                <TranscriptRow
                  key={rowKeys[index]}
                  item={item}
                  prevMessage={rowPrevMessage}
                  lazyRows={lazyRows}
                  {...rowContext}
                />
              );
            });
          })()}
        </>
      )}
      </div>
    </div>
  );
}

export default memo(ChatMessagesPane);
