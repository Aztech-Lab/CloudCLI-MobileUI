import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  Dispatch,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  SetStateAction,
  TouchEvent,
} from 'react';
import { useTranslation } from 'react-i18next';

import { api, ApiRequestError } from '@/shared/api';
import { PROVIDER_PERMISSION_PREFERENCE_KEYS } from '@/shared/constants';
import { readUserPreference } from '@/shared/userSettings';
import type { BackgroundSendChoice, BackgroundTaskSummary, CommandModalPayload, CostCommandData, HelpCommandData, MarkSessionBackground, MarkSessionProcessing, ModelCommandData, PendingSteer, QueuedDraft, SessionActivity, SessionActivityMap, StatusCommandData, SteerOutcome,QueuedSendOptions,ChatMessage,PendingPermissionRequest,PermissionMode,SessionEstablishedContext,Project,ProjectSession,LLMProvider,SlashCommand } from '@/shared/types';
import { grantClaudeToolPermission } from '@/modules/chat/utils/chatPermissions';
import {
  canJoinRunningProcess,
  createdSessionOf,
  isSlashCommandText,
  matchSlashCommand,
  readSubmission,
  rememberAdoptedSend,
  sendFrameOf,
  sideQuestionOf,
  steersIntoTurn,
  userEchoOf,
} from '@/modules/chat/utils/composerSubmission';
import type { PendingAdoptedSend, ReadySend, Submission, SubmitOptions } from '@/modules/chat/utils/composerSubmission';
import { createUuidV4 } from '@/modules/chat/utils/uuid';
import {
  appendQueuedMessage,
  clearQueuedMessage,
  hydrateChatDrafts,
  readDraftText,
  readQueuedMessage,
  subscribeToChatDrafts,
  writeDraftText,
} from '@/shared/chatDrafts';
import { escapeRegExp } from '@/modules/chat/utils/chatFormatting';
import { describeBackgroundTask, ownBackgroundTasks } from '@/modules/chat/utils/backgroundTasks';
import { textareaTextBox } from '@/modules/chat/utils/sendFlight';
import type { SendFlights } from '@/modules/chat/utils/sendFlight';
import { useFileMentions } from '@/modules/chat/hooks/useFileMentions';
import { useInputHistory } from '@/modules/chat/hooks/useInputHistory';
import { useSlashCommands } from '@/modules/chat/hooks/useSlashCommands';
import { useAskSideQuestion } from '@/modules/chat/hooks/useSideQuestions';
import { useComposerAttachments } from '@/modules/chat/hooks/useComposerAttachments';
import { useBackgroundSendPrompt } from '@/modules/chat/hooks/useBackgroundSendPrompt';

type UseChatComposerStateArgs = {
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  /** Bumped on every New Session click; a new chat's session records the value its send started under. */
  newSessionTrigger?: number;
  provider: LLMProvider;
  permissionMode: PermissionMode | string;
  cyclePermissionMode: () => void;
  resolvePermissionModeForProvider: (provider: LLMProvider, requestedMode: PermissionMode | string) => PermissionMode;
  /**
   * Model every send and command carries: the open session's model when there
   * is one, otherwise the user's per-provider selection.
   */
  currentProviderModel: string;
  currentProviderEffort: string;
  isLoading: boolean;
  /** [local] Reads the session's latest transcript page; a run's end asks for one. */
  readLatestHistory: (sessionId: string) => Promise<void>;
  processingSessions?: SessionActivityMap;
  canAbortSession: boolean;
  tokenBudget: Record<string, unknown> | null;
  sendMessage: (message: unknown) => void;
  /** Whether the chat socket is currently open; a side-question ask while it is not would send nothing and leave the optimistic entry pending forever. */
  isConnected?: boolean;
  sendByCtrlEnter?: boolean;
  /** From the capability matrix, like `supportsSideQuestions`: whether the provider can take a message into a running turn (`chat.steer`). Gates the send menu's Steer choice. */
  supportsSteering?: boolean;
  /**
   * [local] From the capability matrix, like `supportsSteering`: whether a
   * message sent while the session's background work runs joins the process
   * that work runs under, so the work keeps running. Such sends carry
   * `adoptHeld` and skip the background-work dialog.
   */
  supportsBackgroundAdoption?: boolean;
  onSessionProcessing?: MarkSessionProcessing;
  /** [local] Puts a session back to its background work when the server refused to add a message to it. */
  onSessionBackground?: MarkSessionBackground;
  /** [local] Withdraws one optimistic transcript row by id: the echo of a send the server refused before it became a turn. */
  removeOptimisticMessage?: (sessionId: string, messageId: string) => void;
  /**
   * Invoked with the freshly allocated session id when the user sends the
   * first message of a brand-new conversation. The backend allocates the id
   * via POST /api/providers/sessions BEFORE the websocket send, so the id is
   * stable for the conversation's whole lifetime — the consumer navigates to
   * /session/:id and records it as the current session.
   */
  onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  /** Runs the `/clear` command: clears the open session's context. */
  onClearContext?: () => void;
  scrollToBottom: () => void;
  addMessage: (msg: ChatMessage) => void;
  setIsUserScrolledUp: (isScrolledUp: boolean) => void;
  setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>;
  /** From the capability matrix, exactly like `supportsSessionForking`; false until it has loaded. Gates the `/btw` branch. */
  supportsSideQuestions?: boolean;
  /** [local] Where a sent message flies from: the composer's text, or the card of a steered message the agent just read. */
  sendFlights?: SendFlights;
};

type MentionableFile = {
  name: string;
  path: string;
};

type CommandExecutionResult = {
  type: 'builtin' | 'custom';
  action?: string;
  data?: any;
  content?: string;
  hasBashCommands?: boolean;
  hasFileIncludes?: boolean;
};





const createFakeSubmitEvent = () => {
  return { preventDefault: () => undefined } as unknown as FormEvent<HTMLFormElement>;
};

/** Whether a live user message is the echo of the steered message with this id. */
const isEchoOfSteer = (echoId: string, messageId: string): boolean => (
  // A text-only message is echoed under its own id; one with images is split
  // into parts named `<id>_text_<n>` / `<id>_images`.
  echoId === messageId || echoId.startsWith(`${messageId}_`)
);

// A message left a chat that is no longer open: that chat's draft still holds it, and going
// back and pressing Enter would send it again. Text the user edited since stays.
const clearDraftIfUnchanged = (scope: string | null, text: string) => {
  if (scope && readDraftText(scope) === text) {
    writeDraftText(scope, '');
  }
};

const restoreQueuedDraft = (sessionKey: string): QueuedDraft | null => {
  const saved = readQueuedMessage(sessionKey);
  return saved
    ? {
        content: saved.content,
        attachments: [],
        uploadedAttachments: saved.attachments ?? saved.images,
        options: saved.options,
      }
    : null;
};

// Whether the card already shows this stored queued message. Send options are
// not compared: the card does not show them.
const showsQueuedMessage = (card: QueuedDraft, stored: QueuedDraft): boolean => (
  card.content === stored.content
  && JSON.stringify(card.uploadedAttachments ?? []) === JSON.stringify(stored.uploadedAttachments ?? [])
);

// Whether a stored queued message is the card's message with more added after
// it (by this tab or another one), rather than a different message: only then
// do the card's browser files still belong to it. A card holds browser files
// only for attachments it uploaded, and every upload gets its own descriptor,
// so the stored message must start with the card's descriptors.
const extendsQueuedMessage = (card: QueuedDraft, stored: QueuedDraft): boolean => {
  const cardUploads = card.uploadedAttachments ?? [];
  const storedUploads = stored.uploadedAttachments ?? [];
  return JSON.stringify(storedUploads.slice(0, cardUploads.length)) === JSON.stringify(cardUploads);
};

const getNotificationSessionSummary = (
  selectedSession: ProjectSession | null,
  fallbackInput: string,
): string | null => {
  const sessionSummary = selectedSession?.summary || selectedSession?.name || selectedSession?.title;
  if (typeof sessionSummary === 'string' && sessionSummary.trim()) {
    const normalized = sessionSummary.replace(/\s+/g, ' ').trim();
    return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized;
  }

  const normalizedFallback = fallbackInput.replace(/\s+/g, ' ').trim();
  if (!normalizedFallback) {
    return null;
  }

  return normalizedFallback.length > 80 ? `${normalizedFallback.slice(0, 77)}...` : normalizedFallback;
};

/**
 * Enter that CONFIRMS an IME candidate must not also submit.
 *
 * `event.isComposing` alone is not enough: Safari fires `compositionend` BEFORE the confirming
 * Enter's `keydown`, so the flag is already `false` by the time the handler runs. Chrome and
 * Firefox fire it after, which is why the naive guard looks correct on those two and the bug
 * reads as Safari-only. A tight window after `compositionend` covers it — that sequence is
 * synchronous (microseconds), while a human pressing Enter a second time takes >= 100ms and
 * never lands inside it.
 */
const SAFARI_IME_RACE_WINDOW_MS = 30;

/**
 * A phone or tablet types through an on-screen keyboard: its return key is
 * labelled "new line", and Shift+Enter — the desktop combination for a newline
 * in Enter-to-send mode — cannot be typed on it at all. `(pointer: coarse)`
 * marks exactly those primary inputs; a touch laptop keeps its fine primary
 * pointer and with it the desktop Enter behaviour.
 */
function isSoftKeyboardEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(pointer: coarse)').matches;
}

/** The composer's input state machine — text, drafts, sending, queueing and the keyboard handling around them; used by ChatInterface. */
export function useChatComposerState({
  selectedProject,
  selectedSession,
  currentSessionId,
  newSessionTrigger,
  provider,
  permissionMode,
  cyclePermissionMode,
  resolvePermissionModeForProvider,
  currentProviderModel,
  currentProviderEffort,
  isLoading,
  readLatestHistory,
  processingSessions,
  canAbortSession,
  tokenBudget,
  sendMessage,
  isConnected = true,
  supportsSideQuestions = false,
  sendByCtrlEnter,
  supportsSteering = false,
  supportsBackgroundAdoption = false,
  onSessionProcessing,
  onSessionBackground,
  removeOptimisticMessage,
  onSessionEstablished,
  onFileOpen,
  onShowSettings,
  onClearContext,
  scrollToBottom,
  addMessage,
  setIsUserScrolledUp,
  setPendingPermissionRequests,
  sendFlights,
}: UseChatComposerStateArgs) {
  const { t } = useTranslation('chat');
  // The composer text together with the chat scope it belongs to. They are one
  // state rather than a value plus a ref because they have to move in lockstep:
  // on a session switch there is one commit where the scope has already changed
  // while the text has not, and anything that persisted the text in that commit
  // would write the previous session's message into the new session's draft.
  // A ref cannot express this — React evaluates a state updater eagerly, so a
  // ref set inside one is already ahead by the time the effects run.
  //
  // Restored synchronously from the draft mirror so a reload shows what was
  // being typed on the first paint rather than after the drafts request lands.
  /**
   * The already-sent message the composer is currently replacing, or null.
   *
   * Holds the anchor rather than the message, because that is all the send
   * needs and it keeps a stale message object from being captured while the
   * transcript refreshes underneath the composer.
   */
  const [editingAnchorId, setEditingAnchorId] = useState<string | null>(null);

  const [inputState, setInputState] = useState<{ scope: string | null; value: string }>(() => {
    if (typeof window === 'undefined') {
      return { scope: null, value: '' };
    }
    const initialScope = selectedSession?.id || currentSessionId
      || (selectedProject ? `project:${selectedProject.projectId}` : null);
    return {
      scope: initialScope,
      value: initialScope ? readDraftText(initialScope) : '',
    };
  });
  const input = inputState.value;
  // [local] Whether sending what the composer holds joins the session's
  // running process, so its background work keeps running. Read by the send
  // menu, which says which of the two a send does.
  const adoptsBackground = canJoinRunningProcess(supportsBackgroundAdoption, Boolean(editingAnchorId), input);
  const {
    attachedFiles,
    setAttachedFiles,
    attachmentUploads,
    removeAttachment,
    attachmentRejections,
    dismissAttachmentRejections,
    handlePaste,
    getRootProps,
    getInputProps,
    isDragActive,
    openAttachmentPicker,
  } = useComposerAttachments();
  // [local] The files a send is waiting on, while their uploads finish. The
  // send key shows their progress, so the wait is never silent.
  const [uploadWait, setUploadWait] = useState<readonly File[] | null>(null);
  /**
   * The descriptors of a send's files, from the uploads that started when
   * they were attached; null when one failed or was removed meanwhile (its
   * chip says why, and the message stays in the composer). Always settles:
   * every upload attempt ends within the stall window.
   */
  const awaitAttachmentUploads = useCallback(async (files: File[]): Promise<unknown[] | null> => {
    if (attachmentUploads.allUploaded(files)) {
      return attachmentUploads.whenUploaded(files);
    }
    setUploadWait(files);
    const descriptors = await attachmentUploads.whenUploaded(files);
    setUploadWait(null);
    return descriptors;
  }, [attachmentUploads]);
  const [isTextareaExpanded, setIsTextareaExpanded] = useState(false);
  const [commandModalPayload, setCommandModalPayload] = useState<CommandModalPayload | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputHighlightRef = useRef<HTMLDivElement>(null);
  const textareaLineHeightRef = useRef<number | null>(null);
  const lastAutosizedInputRef = useRef<string | null>(null);
  const handleSubmitRef = useRef<
    ((
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      queuedSubmission?: QueuedDraft,
      submitOptions?: SubmitOptions,
    ) => Promise<void>) | null
  >(null);
  const inputValueRef = useRef(input);
  // Read when a send starts, so the established session reports that send's
  // New Session trigger even if the user clicks New Session while it is out.
  // Written once committed, never from a render React throws away.
  const newSessionTriggerRef = useRef(newSessionTrigger);
  useLayoutEffect(() => {
    newSessionTriggerRef.current = newSessionTrigger;
  }, [newSessionTrigger]);
  const selectedProjectId = selectedProject?.projectId;
  // Prefer the stable backend-allocated id (selectedSession.id) but fall back
  // to currentSessionId for a just-established session that hasn't been
  // handed back to the parent's `selectedSession` prop yet.
  const sessionKey = selectedSession?.id || currentSessionId || null;
  // Always the composer's own `sendMessage`, never `useWebSocket()` directly,
  // which throws outside a provider and would break the composer's tests.
  const askSideQuestion = useAskSideQuestion(sendMessage);
  // The chat scope a draft belongs to: the open session, or the project for a
  // chat that has not been sent yet and so has no session id. Drafts used to be
  // keyed by project alone, so every session in a project shared one draft.
  const draftScope = sessionKey ?? (selectedProjectId ? `project:${selectedProjectId}` : null);
  const draftScopeRef = useRef(draftScope);
  // Composition is tracked on `window` in the capture phase rather than on the textarea, so a
  // composition that starts in one field and ends after focus moves still closes cleanly.
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);

  useEffect(() => {
    const onStart = () => {
      isComposingRef.current = true;
    };
    const onEnd = () => {
      isComposingRef.current = false;
      lastCompositionEndAtRef.current = performance.now();
    };
    // `blur` does not bubble, but a capture-phase listener on `window` still sees it on the way
    // down — otherwise a composition abandoned by clicking away would stay open forever.
    const onBlur = () => {
      isComposingRef.current = false;
    };
    window.addEventListener('compositionstart', onStart, true);
    window.addEventListener('compositionend', onEnd, true);
    window.addEventListener('blur', onBlur, true);
    return () => {
      window.removeEventListener('compositionstart', onStart, true);
      window.removeEventListener('compositionend', onEnd, true);
      window.removeEventListener('blur', onBlur, true);
    };
  }, []);

  const setInput = useCallback<Dispatch<SetStateAction<string>>>((next) => {
    setInputState((previous) => ({
      scope: draftScopeRef.current,
      value: typeof next === 'function' ? next(previous.value) : next,
    }));
  }, []);
  const sessionKeyRef = useRef(sessionKey);
  // Written once committed, never from a render React throws away.
  useLayoutEffect(() => {
    draftScopeRef.current = draftScope;
    sessionKeyRef.current = sessionKey;
  }, [draftScope, sessionKey]);

  // Recall writes go through the same pair of stores a send reads: the state
  // (for the render) and inputValueRef (so an immediate Enter submits the
  // recalled text, not a stale value).
  const setInputFromHistory = useCallback((value: string) => {
    setInput(value);
    inputValueRef.current = value;
  }, [setInput]);
  const { recordSentMessage, handleHistoryKeyDown } = useInputHistory({
    setInput: setInputFromHistory,
    textareaRef,
    scope: draftScope,
  });

  const [queuedDraft, setQueuedDraft] = useState<QueuedDraft | null>(() => {
    if (typeof window === 'undefined' || !sessionKey) {
      return null;
    }
    return restoreQueuedDraft(sessionKey);
  });
  // Which session the in-memory `queuedDraft` belongs to, so editing or
  // deleting the card clears that session's queued message.
  const queuedDraftSessionRef = useRef<string | null>(sessionKey);

  // Messages this tab sent into a running turn that the agent has not read
  // yet. Each is a card above the composer until its echo reaches the
  // transcript; the run ending without it puts the text back in the composer,
  // and a refusal (the turn had already ended) queues it as the next turn.
  const [pendingSteers, setPendingSteers] = useState<PendingSteer[]>([]);
  // Read by the outcome handler, which the realtime listener calls between
  // renders: a refusal can follow an acceptance before React re-renders.
  // Written only through `updatePendingSteers` below, with the state.
  const pendingSteersRef = useRef(pendingSteers);

  const handleBuiltInCommand = useCallback(
    (result: CommandExecutionResult) => {
      const { action, data } = result;
      switch (action) {
        case 'help':
          setCommandModalPayload({
            kind: 'help',
            data: (data || {}) as HelpCommandData,
          });
          break;

        case 'models':
          setCommandModalPayload({
            kind: 'models',
            data: (data || {}) as ModelCommandData,
          });
          break;

        case 'cost': {
          setCommandModalPayload({
            kind: 'cost',
            data: (data || {}) as CostCommandData,
          });
          break;
        }

        case 'status': {
          setCommandModalPayload({
            kind: 'status',
            data: (data || {}) as StatusCommandData,
          });
          break;
        }

        case 'memory':
          if (data.error) {
            addMessage({
              type: 'assistant',
              content: `Warning: ${data.message}`,
              timestamp: Date.now(),
            });
          } else {
            addMessage({
              type: 'assistant',
              content: `${data.message}\n\nPath: \`${data.path}\``,
              timestamp: Date.now(),
            });
            if (data.exists && onFileOpen) {
              onFileOpen(data.path);
            }
          }
          break;

        case 'config':
          onShowSettings?.();
          break;

        case 'clear':
          onClearContext?.();
          break;

        default:
          console.warn('Unknown built-in command action:', action);
      }
    },
    [onClearContext, onFileOpen, onShowSettings, addMessage],
  );

  const closeCommandModal = useCallback(() => {
    setCommandModalPayload(null);
  }, []);

  const handleCustomCommand = useCallback(async (result: CommandExecutionResult) => {
    const { content, hasBashCommands } = result;

    if (hasBashCommands) {
      const confirmed = window.confirm(
        'This command contains bash commands that will be executed. Do you want to proceed?',
      );
      if (!confirmed) {
        addMessage({
          type: 'assistant',
          content: 'Command execution cancelled',
          timestamp: Date.now(),
        });
        return;
      }
    }

    const commandContent = content || '';
    setInput(commandContent);
    inputValueRef.current = commandContent;

    // Defer submit to next tick so the command text is reflected in UI before dispatching.
    // The expanded body is the message itself: it skips slash-command interception.
    setTimeout(() => {
      if (handleSubmitRef.current) {
        handleSubmitRef.current(createFakeSubmitEvent(), undefined, { skipCommandInterception: true });
      }
    }, 0);
  }, [addMessage, setInput]);

  const executeCommand = useCallback(
    async (command: SlashCommand, rawInput?: string) => {
      if (!command || !selectedProject) {
        return;
      }

      try {
        const effectiveInput = rawInput ?? input;
        // Everything typed after the command name is its argument text, line
        // breaks included (`[\s\S]`, unlike `.`), trimmed as the Claude Code CLI
        // does. `$ARGUMENTS` gets it verbatim; `$1`, `$2`, … get its tokens.
        // The name must open the input and end at whitespace or the end: a pick
        // from the slash menu passes the whole composer, where the name may
        // appear later or inside a longer word ("see /echo2 …" has no arguments).
        const commandMatch = effectiveInput
          .trimStart()
          .match(new RegExp(`^${escapeRegExp(command.name)}(?=\\s|$)([\\s\\S]*)`));
        const rawArgs = commandMatch ? commandMatch[1].trim() : '';
        const args = rawArgs ? rawArgs.split(/\s+/) : [];

        // The `/api/commands/execute` context sends `projectId` now instead of
        // a folder-derived project name; the path is still included verbatim.
        const context = {
          projectPath: selectedProject.fullPath || selectedProject.path,
          projectId: selectedProject.projectId,
          // The selected session first: currentSessionId can still name the previous one.
          sessionId: sessionKey,
          provider,
          model: currentProviderModel,
          tokenUsage: tokenBudget,
        };

        const response = await api.commands.execute({
          commandName: command.name,
          commandPath: command.path,
          args,
          rawArgs,
          context,
        });

        if (!response.ok) {
          let errorMessage = `Failed to execute command (${response.status})`;
          try {
            const errorData = await response.json();
            errorMessage = errorData?.message || errorData?.error || errorMessage;
          } catch {
            // Ignore JSON parse failures and use fallback message.
          }
          throw new Error(errorMessage);
        }

        const result = (await response.json()) as CommandExecutionResult;
        if (result.type === 'builtin') {
          handleBuiltInCommand(result);
          setInput('');
          inputValueRef.current = '';
        } else if (result.type === 'custom') {
          await handleCustomCommand(result);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        console.error('Error executing command:', error);
        addMessage({
          type: 'assistant',
          content: `Error executing command: ${message}`,
          timestamp: Date.now(),
        });
      }
    },
    [
      currentProviderModel,
      handleBuiltInCommand,
      handleCustomCommand,
      input,
      provider,
      selectedProject,
      sessionKey,
      addMessage,
      tokenBudget,
      setInput,
    ],
  );

  const {
    slashCommands,
    slashCommandsCount,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    handleCommandInputChange,
    handleCommandMenuKeyDown,
  } = useSlashCommands({
    selectedProject,
    provider,
    input,
    setInput,
    textareaRef,
    onExecuteCommand: executeCommand,
  });

  const {
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    setCursorPosition,
    handleFileMentionsKeyDown,
  } = useFileMentions({
    selectedProject,
    input,
    setInput,
    textareaRef,
  });

  const syncInputOverlayScroll = useCallback((target: HTMLTextAreaElement) => {
    if (!inputHighlightRef.current || !target) {
      return;
    }
    inputHighlightRef.current.scrollTop = target.scrollTop;
    inputHighlightRef.current.scrollLeft = target.scrollLeft;
  }, []);

  const resizeTextarea = useCallback((target: HTMLTextAreaElement) => {
    target.style.height = 'auto';
    const nextHeight = Math.max(22, target.scrollHeight);
    target.style.height = `${nextHeight}px`;

    let lineHeight = textareaLineHeightRef.current;
    if (!lineHeight) {
      lineHeight = parseInt(window.getComputedStyle(target).lineHeight);
      textareaLineHeightRef.current = Number.isFinite(lineHeight) ? lineHeight : 24;
    }

    const expanded = nextHeight > (textareaLineHeightRef.current || 24) * 2;
    setIsTextareaExpanded((previous) => previous === expanded ? previous : expanded);
    lastAutosizedInputRef.current = target.value;
  }, []);


  // Snapshot of everything `chat.send` needs beyond the text itself. Built at
  // send time for immediate sends and at queue time for queued ones, so a
  // queued message keeps the provider settings it was composed under even if
  // it is later dispatched outside this composer (app-level auto-send).
  const buildSendOptions = useCallback((currentInput: string): QueuedSendOptions => {
    const getToolsSettings = () => readUserPreference(
      PROVIDER_PERMISSION_PREFERENCE_KEYS[provider],
      {
        allowedTools: [],
        disallowedTools: [],
        skipPermissions: false,
      },
    );

    const toolsSettings = getToolsSettings();

    return {
      model: currentProviderModel,
      effort: currentProviderEffort,
      permissionMode: resolvePermissionModeForProvider(provider, permissionMode),
      toolsSettings,
      skipPermissions: toolsSettings?.skipPermissions || false,
      sessionSummary: getNotificationSessionSummary(selectedSession, currentInput),
    };
  }, [
    currentProviderEffort,
    currentProviderModel,
    permissionMode,
    provider,
    resolvePermissionModeForProvider,
    selectedSession,
  ]);

  // [local] A message queued behind the turn being written, when it could join
  // the session's running process, says so in its stored options: the server
  // then sends it once that turn ends rather than after all background work.
  // Added at each place a message is queued, not in `buildSendOptions`, which
  // scheduled messages use too.
  const withAdoptionWhenQueued = useCallback(
    (options: QueuedSendOptions, content: string, editing: boolean): QueuedSendOptions => (
      canJoinRunningProcess(supportsBackgroundAdoption, editing, content)
        ? { ...options, adoptHeld: true }
        : options
    ),
    [supportsBackgroundAdoption],
  );

  // [local] Sends that asked to join the session's running process, by the
  // message id they were sent with. A ref, not state: nothing renders from it;
  // only a refusal reads it, from the realtime listener.
  const pendingAdoptedSendsRef = useRef(new Map<string, PendingAdoptedSend>());

  // Read at send time through a ref: the map changes on every poll, and a
  // submit handler rebuilt that often would re-render the whole composer.
  const processingSessionsRef = useRef(processingSessions);
  useEffect(() => {
    processingSessionsRef.current = processingSessions;
  }, [processingSessions]);

  const { backgroundSendPrompt, askBeforeSendingOverBackgroundWork, resolveBackgroundSendPrompt } = useBackgroundSendPrompt();

  // Empties the open composer's text and closes what typing opened (the command
  // menu, the grown textarea), once its message has gone somewhere.
  const resetComposerText = useCallback(() => {
    setInput('');
    inputValueRef.current = '';
    resetCommandMenuState();
    setIsTextareaExpanded(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [resetCommandMenuState, setInput]);

  // A side question never touches the session: on a successful ask, the
  // typed text is cleared the same way a sent message is, without the parts
  // (queued draft, session processing) that belong only to an actual turn.
  // A side question cannot carry attachments, so they are left untouched — unlike a real
  // send, which takes them. Called only when `askSideQuestion` returned
  // `true`; a refusal (no connection) leaves the text in place too, so the
  // user does not lose what they typed.
  //
  // Also ends edit mode, matching `cancelEditMessage`: a side question asked
  // while editing a sent message must not leave `editingAnchorId` set over
  // the now-empty composer, which previously turned the next plain send into
  // a `chat.edit-send` that replaced the edited turn and everything after it.
  //
  // `scope` is the chat the question was typed in: a send that waited for an
  // upload can be answered from the background-work dialog after a chat
  // switch, and the chat open by then keeps its text. The chat left keeps text edited since, too.
  const clearComposerAfterSideQuestion = useCallback((text: string, scope: string | null = draftScopeRef.current) => {
    if (scope !== draftScopeRef.current) {
      if (scope && readDraftText(scope) === text) {
        writeDraftText(scope, '');
      }
      return;
    }
    if (scope) {
      writeDraftText(scope, '');
    }
    setInput('');
    inputValueRef.current = '';
    setEditingAnchorId(null);
    resetCommandMenuState();
    setIsTextareaExpanded(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [resetCommandMenuState, setInput]);

  // Shared by the `/btw` command, Option/Alt+Enter, the background-send
  // dialog's side question choice and the send menu's side question row: all
  // four ask the same way and clear the composer the same way on success, and
  // refuse the same way when there is nothing to ask it on — no connection,
  // no provider support, or (a brand-new chat) no session yet. Without this
  // check here, a caller with no session relied on `useAskSideQuestion`
  // refusing a null `sessionId` on its own, which it does silently: the
  // keypress did nothing, with no error and no explanation. Checking it once,
  // here, means every caller gets the same `noSession` message instead of
  // each needing its own copy of the check.
  const askSideQuestionAndClear = useCallback(
    (sessionId: string | null, text: string, scope?: string | null) => {
      if (!supportsSideQuestions) {
        addMessage({
          type: 'error',
          content: t('sideQuestion.unsupported'),
          timestamp: Date.now(),
        });
        return;
      }
      if (!sessionId) {
        addMessage({
          type: 'error',
          content: t('sideQuestion.noSession'),
          timestamp: Date.now(),
        });
        return;
      }
      if (askSideQuestion(sessionId, text, { model: currentProviderModel }, isConnected)) {
        clearComposerAfterSideQuestion(text, scope);
      }
    },
    [addMessage, askSideQuestion, clearComposerAfterSideQuestion, currentProviderModel, isConnected, supportsSideQuestions, t],
  );

  // Persist a message to send "when this finishes" and show it as the queued
  // card. Used while a turn is in flight and when the user chooses to queue
  // behind background work. Attachments must already be uploaded.
  //
  // A session has one queued turn. A message queued while another is still
  // waiting is added after it rather than replacing it, so a burst of
  // follow-ups all reach the provider, in order, as that turn. The server
  // does the append against what it has stored, and the card shows what it
  // returns: exactly what will be sent.
  //
  // The composer empties when the message is taken, as it does for a direct
  // send, not when the server answers: what the user types during that round
  // trip is the next follow-up and must not be erased with this one. If the
  // server refuses the message, it goes back into the composer, in front of
  // anything typed since, and the composer says so, rather than showing a card
  // nothing will send.
  //
  // `fromComposer: false` queues a message that already left the composer — a
  // steered message refused because its turn had ended — so whatever the user
  // has typed since stays where it is.
  const queueMessage = useCallback(
    async (durableDraft: QueuedDraft, queuedSessionKey: string | null, { fromComposer = true } = {}) => {
      const queuedFromOpenComposer = fromComposer
        && (!queuedSessionKey || sessionKeyRef.current === queuedSessionKey);
      // Attachments are not kept per chat: the queued ones leave even when another chat is
      // open now, or a send from there would take them along.
      if (fromComposer) {
        setAttachedFiles((files) => files.filter((file) => !durableDraft.attachments.includes(file)));
      }
      if (queuedFromOpenComposer) {
        setInput('');
        inputValueRef.current = '';
        dismissAttachmentRejections();
        resetCommandMenuState();
        setIsTextareaExpanded(false);
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
        if (draftScopeRef.current) {
          writeDraftText(draftScopeRef.current, '');
        }
      } else if (fromComposer && queuedSessionKey && readDraftText(queuedSessionKey) === durableDraft.content) {
        // The user changed sessions during the upload. The composer they left
        // still holds the text as its draft: clear it, or going back and
        // pressing Enter would queue the same message a second time.
        writeDraftText(queuedSessionKey, '');
      }

      let queuedCard = durableDraft;
      let appendedToEarlierMessage = false;
      if (queuedSessionKey) {
        try {
          const { queuedMessage, appended } = await appendQueuedMessage(queuedSessionKey, {
            content: durableDraft.content,
            options: durableDraft.options,
            attachments: durableDraft.uploadedAttachments,
          });
          appendedToEarlierMessage = appended;
          queuedCard = {
            content: queuedMessage.content,
            attachments: durableDraft.attachments,
            uploadedAttachments: queuedMessage.attachments,
            options: queuedMessage.options,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          console.error('Failed to queue message:', error);
          addMessage({
            type: 'error',
            // A slash command is refused by design, and the reason is said in
            // the user's language; any other failure shows the server's text.
            content: error instanceof ApiRequestError && error.code === 'QUEUED_MESSAGE_NOT_COMBINABLE'
              ? t('input.queue.notCombinable')
              : `Failed to queue message: ${message}`,
            timestamp: new Date(),
          });
          const withTypedSince = (typedSince: string) => (
            [durableDraft.content, typedSince].filter((part) => part.trim()).join('\n\n')
          );
          if (sessionKeyRef.current === queuedSessionKey) {
            const restored = withTypedSince(inputValueRef.current);
            setInput(restored);
            inputValueRef.current = restored;
            // The message's files come back with it, also after a switch away and back
            // and for a refused steer: all were taken from this composer.
            setAttachedFiles((current) => [...durableDraft.attachments, ...current]);
            if (draftScopeRef.current) {
              writeDraftText(draftScopeRef.current, restored);
            }
          } else {
            // Browser files cannot follow it into a composer that is not open.
            writeDraftText(queuedSessionKey, withTypedSince(readDraftText(queuedSessionKey)));
          }
          return;
        }
      }

      // Recorded under the session the message was queued FOR, and before
      // the session-switch return below — the queued text must be
      // recallable even when it dispatches without this composer.
      recordSentMessage(durableDraft.content, queuedSessionKey);

      // The server owns dispatch after persistence. If the user changed
      // sessions meanwhile, the durable record is already enough; do not
      // attach its UI card to the newly opened composer.
      if (queuedSessionKey && sessionKeyRef.current !== queuedSessionKey) {
        return;
      }

      queuedDraftSessionRef.current = queuedSessionKey;
      // The browser files of the messages queued before this one stay with
      // the card, so editing it brings all of them back into the composer;
      // not when the earlier one was already sent and this one queued alone.
      setQueuedDraft((previous) => ({
        ...queuedCard,
        attachments: appendedToEarlierMessage && previous && extendsQueuedMessage(previous, queuedCard)
          ? [...previous.attachments, ...queuedCard.attachments]
          : queuedCard.attachments,
      }));
    },
    [addMessage, recordSentMessage, resetCommandMenuState, setInput, setAttachedFiles, dismissAttachmentRejections, t],
  );

  // Every change to the pending steers goes through here so the ref the
  // outcome handler reads is never behind the state.
  const updatePendingSteers = useCallback((update: (current: PendingSteer[]) => PendingSteer[]) => {
    const next = update(pendingSteersRef.current);
    pendingSteersRef.current = next;
    setPendingSteers(next);
  }, []);

  // Sends a message into the session's running turn (`chat.steer`): the agent
  // reads it at its next tool call, without the turn stopping. It leaves the
  // composer at once, as a sent message does, and waits as a card until the
  // agent reads it. Attachments must already be uploaded.
  const steerIntoRunningTurn = useCallback(
    (
      message: { content: string; attachments: File[]; uploadedAttachments: unknown[] },
      steerSessionKey: string,
      urgent = false,
    ) => {
      const messageId = createUuidV4();
      updatePendingSteers((current) => [...current, {
        messageId,
        sessionKey: steerSessionKey,
        content: message.content,
        attachments: message.attachments,
        uploadedAttachments: message.uploadedAttachments,
        status: 'sending',
        // [local] "Send now".
        ...(urgent && { urgent: true }),
      }]);
      sendMessage({
        type: 'chat.steer',
        sessionId: steerSessionKey,
        messageId,
        content: message.content,
        options: { attachments: message.uploadedAttachments },
        ...(urgent && { urgent: true }),
      });
      recordSentMessage(message.content, steerSessionKey);
      // Attachments are not kept per chat: the steered ones leave even when another chat is open now.
      setAttachedFiles((files) => files.filter((file) => !message.attachments.includes(file)));

      if (sessionKeyRef.current === steerSessionKey) {
        setInput('');
        inputValueRef.current = '';
        dismissAttachmentRejections();
        resetCommandMenuState();
        setIsTextareaExpanded(false);
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
        if (draftScopeRef.current) {
          writeDraftText(draftScopeRef.current, '');
        }
      } else if (readDraftText(steerSessionKey) === message.content) {
        // The user changed sessions during the upload; the composer they left
        // must not still hold the message as its draft.
        writeDraftText(steerSessionKey, '');
      }
    },
    [recordSentMessage, resetCommandMenuState, sendMessage, setInput, setAttachedFiles, dismissAttachmentRejections, updatePendingSteers],
  );

  /**
   * Settles a steered message as the realtime handler reports on it. Used by
   * ChatInterface, which hands it to the realtime handler.
   */
  const handleSteerOutcome = useCallback(
    (_sessionId: string, messageId: string, outcome: SteerOutcome) => {
      // [local] The answer to a withdraw. Withdrawn: the message never reaches
      // the agent, so it goes back into the composer like an unread one after
      // a Stop. Too late: the card stays until its echo, saying so.
      if (outcome === 'withdrawn' || outcome === 'notWithdrawn') {
        const target = pendingSteersRef.current.find((candidate) => candidate.messageId === messageId);
        if (!target) {
          return;
        }
        if (outcome === 'notWithdrawn') {
          updatePendingSteers((current) => current.map((candidate) => (
            candidate.messageId === messageId ? { ...candidate, status: 'accepted', withdrawFailed: true } : candidate
          )));
          return;
        }
        updatePendingSteers((current) => current.filter((candidate) => candidate.messageId !== messageId));
        const withTypedSince = (typedSince: string) => (
          [target.content, typedSince].filter((part) => part.trim()).join('\n\n')
        );
        if (sessionKeyRef.current !== target.sessionKey) {
          writeDraftText(target.sessionKey, withTypedSince(readDraftText(target.sessionKey)));
          return;
        }
        const restored = withTypedSince(inputValueRef.current);
        setInput(restored);
        inputValueRef.current = restored;
        setAttachedFiles((current) => [...target.attachments, ...current.filter((file) => !target.attachments.includes(file))]);
        writeDraftText(target.sessionKey, restored);
        return;
      }
      if (outcome === 'delivered') {
        const delivered = pendingSteersRef.current.find((steer) => isEchoOfSteer(messageId, steer.messageId));
        if (delivered) {
          // [local] Its echo, stored under `messageId`, flies in from the card.
          sendFlights?.launchFromPad(delivered.messageId, messageId);
          updatePendingSteers((current) => current.filter((steer) => !isEchoOfSteer(messageId, steer.messageId)));
        }
        return;
      }

      const steer = pendingSteersRef.current.find((candidate) => candidate.messageId === messageId);
      if (!steer) {
        return;
      }
      if (outcome === 'accepted') {
        updatePendingSteers((current) => current.map((candidate) => (
          candidate.messageId === messageId ? { ...candidate, status: 'accepted' } : candidate
        )));
        return;
      }

      // Refused: the turn had already ended when it arrived. The user meant it
      // for this conversation now, so it goes out as the next turn — the
      // queue sends it as soon as the session is idle, which it about is.
      updatePendingSteers((current) => current.filter((candidate) => candidate.messageId !== messageId));
      void queueMessage({
        content: steer.content,
        attachments: steer.attachments,
        uploadedAttachments: steer.uploadedAttachments,
        // [local] A steer is never an edit.
        options: withAdoptionWhenQueued(buildSendOptions(steer.content), steer.content, false),
      }, steer.sessionKey, { fromComposer: false });
    },
    [buildSendOptions, queueMessage, sendFlights, setInput, setAttachedFiles, updatePendingSteers, withAdoptionWhenQueued],
  );

  /**
   * [local] Takes back a message sent into the running turn that the agent has
   * not read yet (`chat.cancel-steer`). The card shows it is being withdrawn;
   * the answer, through `handleSteerOutcome`, either puts the message back into
   * the composer or says it was too late.
   */
  const withdrawSteer = useCallback((messageId: string) => {
    const steer = pendingSteersRef.current.find((candidate) => candidate.messageId === messageId);
    if (!steer || steer.status !== 'accepted') {
      return;
    }
    updatePendingSteers((current) => current.map((candidate) => (
      candidate.messageId === messageId ? { ...candidate, status: 'withdrawing', withdrawFailed: false } : candidate
    )));
    sendMessage({ type: 'chat.cancel-steer', sessionId: steer.sessionKey, messageId });
  }, [sendMessage, updatePendingSteers]);

  // The open session's steered messages the server took but the agent never read. [local] One
  // being withdrawn is as unread.
  const unreadSteers = useCallback(() => pendingSteersRef.current.filter(
    (steer) => steer.sessionKey === sessionKey && (steer.status === 'accepted' || steer.status === 'withdrawing'),
  ), [sessionKey]);

  // Nothing will send these now, so they go back into the composer (ahead of anything typed since)
  // rather than vanishing or being sent behind the user's back after a stop.
  const restoreSteers = useCallback((steers: PendingSteer[]) => {
    if (steers.length === 0 || !sessionKey) {
      return;
    }
    updatePendingSteers((current) => current.filter((steer) => !steers.includes(steer)));
    const restored = [...steers.map((steer) => steer.content), inputValueRef.current]
      .filter((part) => part.trim())
      .join('\n\n');
    setInput(restored);
    inputValueRef.current = restored;
    setAttachedFiles((current) => [...steers.flatMap((steer) => steer.attachments), ...current]);
    writeDraftText(sessionKey, restored);
  }, [sessionKey, setInput, setAttachedFiles, updatePendingSteers]);

  // [local] When the open session's run last ended. A card still unread then may yet be one the
  // agent read: its live echo can be lost (a dropped socket while the run ends), so only the
  // transcript as of a read after that moment settles it. The run's end asks for that read.
  const runEndedRef = useRef<{ sessionKey: string | null; at: number }>({ sessionKey: null, at: 0 });
  const wasLoadingRef = useRef({ isLoading, sessionKey });
  const isLoadingRef = useRef(isLoading);
  useEffect(() => {
    isLoadingRef.current = isLoading;
    const was = wasLoadingRef.current;
    wasLoadingRef.current = { isLoading, sessionKey };
    if (was.isLoading && !isLoading && was.sessionKey === sessionKey && sessionKey) {
      runEndedRef.current = { sessionKey, at: Date.now() };
      void readLatestHistory(sessionKey);
    }
  }, [isLoading, readLatestHistory, sessionKey]);

  /**
   * [local] Settles the open session's cards against its transcript (`historyAsOf`: when the
   * server read that transcript, or null before the session's first read). Cards stay with the
   * session they were sent into across a switch, and their live echo can be missed, so: a card
   * whose message the transcript holds was delivered and goes; a card still unread in a
   * transcript read after the run ended, with no turn running, is one the run ended without (a
   * stop, a failure), and goes back into the composer. Never on an older read: a message the
   * agent did read would come back and could be sent twice.
   */
  const reconcileSteersWithHistory = useCallback((rowIds: readonly string[], historyAsOf: number | null) => {
    const mine = pendingSteersRef.current.filter((steer) => steer.sessionKey === sessionKey);
    if (mine.length === 0) {
      return;
    }
    const delivered = mine.filter((steer) => rowIds.some((rowId) => isEchoOfSteer(rowId, steer.messageId)));
    if (delivered.length > 0) {
      updatePendingSteers((current) => current.filter((steer) => !delivered.includes(steer)));
    }
    const runEnded = runEndedRef.current.sessionKey === sessionKey ? runEndedRef.current.at : 0;
    if (historyAsOf !== null && historyAsOf >= runEnded && !isLoadingRef.current) {
      restoreSteers(unreadSteers().filter((steer) => !delivered.includes(steer)));
    }
  }, [restoreSteers, sessionKey, unreadSteers, updatePendingSteers]);

  // Only the open session's cards are shown.
  const visiblePendingSteers = useMemo(
    () => pendingSteers.filter((steer) => steer.sessionKey === sessionKey),
    [pendingSteers, sessionKey],
  );

  // The stages of a send, in the order `submitMessage` runs them. Each reads the message from
  // the submission it is given, never from the composer.

  // Puts a queued draft back as the card, without uploading its files again.
  const requeueDraft = useCallback((draft: QueuedDraft) => {
    queuedDraftSessionRef.current = sessionKey;
    setQueuedDraft(draft);
  }, [sessionKey]);

  // A turn is already in flight: stash this message instead of sending it, or
  // steer it into that turn. The queued record holds the uploaded descriptors,
  // which can be sent even if another session is open later.
  const holdForRunningTurn = useCallback(async (submission: Submission) => {
    // A run can restart in the tiny gap between scheduling and flushing a
    // queued submission. Put the same durable draft back.
    if (submission.queued) {
      requeueDraft(submission.queued);
      return;
    }
    const steers = steersIntoTurn(submission, { supportsSteering, sessionKey, editing: Boolean(editingAnchorId) });
    const queuedOptions = buildSendOptions(submission.content);
    const uploadedAttachments = await awaitAttachmentUploads(submission.attachments);
    if (!uploadedAttachments) {
      return;
    }
    const message = { content: submission.content, attachments: submission.attachments, uploadedAttachments };
    if (steers && sessionKey) {
      steerIntoRunningTurn(message, sessionKey, submission.options.urgent === true);
      return;
    }
    await queueMessage({
      ...message,
      options: withAdoptionWhenQueued(queuedOptions, submission.content, Boolean(editingAnchorId)),
    }, sessionKey);
  }, [
    awaitAttachmentUploads,
    buildSendOptions,
    editingAnchorId,
    queueMessage,
    requeueDraft,
    sessionKey,
    steerIntoRunningTurn,
    supportsSteering,
    withAdoptionWhenQueued,
  ]);

  const runSlashCommand = useCallback((command: { command: SlashCommand; input: string }, content: string) => {
    executeCommand(command.command, command.input);
    recordSentMessage(content);
    setAttachedFiles([]);
    dismissAttachmentRejections();
    resetComposerText();
  }, [dismissAttachmentRejections, executeCommand, recordSentMessage, resetComposerText, setAttachedFiles]);

  // The conversation always has a stable backend-allocated session id BEFORE
  // the first websocket send: a brand-new chat allocates one here via the
  // session gateway. There is no client-visible session-id handoff later —
  // this id stays valid for the conversation's lifetime. Null, after an error
  // row, when no session was allocated.
  const startSession = useCallback(async (submission: Submission, sendOptions: QueuedSendOptions): Promise<string | null> => {
    const sessionSummary = getNotificationSessionSummary(selectedSession, submission.content);
    let created: ReturnType<typeof createdSessionOf>;
    try {
      const response = await api.providers.createSession({
        provider,
        projectPath: submission.project.fullPath || submission.project.path || '',
        initialMessage: submission.content,
        model: sendOptions.model,
        effort: sendOptions.effort,
        permissionMode: sendOptions.permissionMode,
      });
      if (!response.ok) {
        throw new Error(`Failed to create session (${response.status})`);
      }
      created = createdSessionOf(await response.json(), sessionSummary);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Session creation failed:', error);
      addMessage({
        type: 'error',
        content: `Failed to start a new session: ${message}`,
        timestamp: new Date(),
      });
      return null;
    }

    if (!created.sessionId) {
      addMessage({
        type: 'error',
        content: 'Failed to start a new session: no session id returned.',
        timestamp: new Date(),
      });
      return null;
    }

    onSessionEstablished?.(created.sessionId, {
      provider,
      project: submission.project,
      summary: created.sessionName,
      newSessionTrigger: submission.newSessionTrigger,
      selection: {
        model: sendOptions.model,
        effort: sendOptions.effort,
        permissionMode: sendOptions.permissionMode,
      },
    });
    return created.sessionId;
  }, [addMessage, onSessionEstablished, provider, selectedSession]);

  // A new turn replaces the CLI process a session's background work runs
  // under: the agents, workflows and commands it still has going are
  // stopped, or finish where nothing is listening. Sending is the user's
  // call, but not one to make for them — and queueing behind the work,
  // which the server holds until it finishes, is the safe alternative.
  // [local] A send that joins the process stops nothing, so it does not
  // ask. Resolves whether the message still goes out as a turn; every other
  // answer is carried out here.
  const sendsOverBackgroundWork = useCallback(async (
    send: ReadySend,
    activity: SessionActivity | undefined,
    joins: boolean,
  ): Promise<boolean> => {
    const work = ownBackgroundTasks(activity?.tasks ?? send.adoptRetry?.tasks ?? [])
      .map((task) => describeBackgroundTask(task, t));
    const choice = send.options.presetBackgroundChoice
      ?? (joins ? 'send' : await askBeforeSendingOverBackgroundWork(work, Boolean(send.adoptRetry)));
    const answers: Record<BackgroundSendChoice, () => boolean | Promise<boolean>> = {
      // Send: one that does not join the process was asked about, and the
      // user chose to stop the work.
      send: () => true,
      cancel: () => false,
      sideQuestion: () => {
        askSideQuestionAndClear(send.sessionId, send.content, send.scope);
        return false;
      },
      queue: async () => {
        if (send.queued) {
          requeueDraft(send.queued);
          return false;
        }
        // Attachments were uploaded above; queue the same descriptors.
        // [local] Stage 4: with the capability it joins the running process
        // as soon as Claude is free, and the background work keeps running.
        // The retry of a refused message cannot join it, so it says so
        // (`adoptHeld: false`) and waits for the work to finish.
        await queueMessage({
          content: send.content,
          attachments: send.attachments,
          uploadedAttachments: send.uploaded,
          options: send.adoptRetry
            ? { ...send.sendOptions, adoptHeld: false }
            : withAdoptionWhenQueued(send.sendOptions, send.content, Boolean(editingAnchorId)),
        }, send.sessionId);
        return false;
      },
    };
    return answers[choice]();
  }, [
    askBeforeSendingOverBackgroundWork,
    askSideQuestionAndClear,
    editingAnchorId,
    queueMessage,
    requeueDraft,
    t,
    withAdoptionWhenQueued,
  ]);

  const sendTurn = useCallback((
    send: ReadySend,
    process: { tasks: BackgroundTaskSummary[]; joins: boolean; stopsWork: boolean },
  ) => {
    // [local] Whether the server may refuse this send rather than stop the
    // session's background work (ADOPT_UNAVAILABLE): every send that is not
    // an edit, joining or not, since the server tries to join the running
    // process for all of them. Such a send carries its own id, which a
    // refusal names; its echo is stored under an id derived from it, so the
    // refusal can take the row back. Any other echo gets a fresh local id,
    // which keys its send flight.
    const refusable = supportsBackgroundAdoption && !editingAnchorId;
    const adoptMessageId = refusable ? createUuidV4() : null;
    const rowId = adoptMessageId ? `local_adopt_${adoptMessageId}` : `local_send_${createUuidV4()}`;

    const userMessage = userEchoOf(send.content, send.uploaded, editingAnchorId, rowId);

    if (adoptMessageId) {
      rememberAdoptedSend(pendingAdoptedSendsRef.current, adoptMessageId, {
        sessionKey: send.sessionId,
        content: send.content,
        attachments: send.attachments,
        uploadedAttachments: send.uploaded,
        rowId,
        tasks: process.tasks,
        sentAt: Date.now(),
      });
    }

    // [local] It flies in from where it was typed: still in the textarea
    // (the composer clears below), unless a queued message or a retry from
    // the background-work dialog is going out instead.
    const textarea = textareaRef.current;
    if (sendFlights && textarea && !send.queued && !send.adoptRetry) {
      sendFlights.launch(rowId, textareaTextBox(textarea), { toEnd: true });
    }
    addMessage(userMessage);
    // Mark this request as processing in the per-session activity map (the
    // single source of truth the indicator derives from). The id is always
    // concrete at this point — no pending placeholder exists anymore.
    onSessionProcessing?.(send.sessionId, {
      statusText: null,
      canInterrupt: true,
    });

    setIsUserScrolledUp(false);
    setTimeout(() => scrollToBottom(), 100);

    sendMessage(sendFrameOf({
      sessionId: send.sessionId,
      content: send.content,
      editingAnchorId,
      sendOptions: send.sendOptions,
      uploadedAttachments: send.uploaded,
      process: { messageId: adoptMessageId, joins: process.joins, stopsWork: process.stopsWork },
    }));
    // Only this send's edit: an edit begun in another chat during the upload stays.
    setEditingAnchorId((current) => (current === editingAnchorId ? null : current));
  }, [
    addMessage,
    editingAnchorId,
    onSessionProcessing,
    scrollToBottom,
    sendFlights,
    sendMessage,
    setIsUserScrolledUp,
    supportsBackgroundAdoption,
  ]);

  const clearAfterSend = useCallback((send: ReadySend) => {
    // Recorded under the (possibly just-allocated) session id, so the first
    // message of a new chat lands in the history of the session the user is
    // navigated to. Queued drafts were recorded when they were queued; the
    // consecutive-duplicate check keeps this second call a no-op.
    recordSentMessage(send.content, send.sessionId);
    // Attachments are not kept per chat, so only the ones just sent go.
    setAttachedFiles((files) => files.filter((file) => !send.attachments.includes(file)));
    // A brand-new chat moves from its project scope to its allocated session id meanwhile.
    const stillOpen = draftScopeRef.current === send.scope || draftScopeRef.current === send.sessionId;
    if (!stillOpen) {
      clearDraftIfUnchanged(send.scope, send.content);
      return;
    }
    if (send.scope) {
      writeDraftText(send.scope, '');
    }
    dismissAttachmentRejections();
    resetComposerText();
  }, [dismissAttachmentRejections, recordSentMessage, resetComposerText, setAttachedFiles]);

  /**
   * One submit, through the stages of a send in order (see composerSubmission.ts): a side
   * question, a turn already running, a slash command, the uploads, the session, the
   * background-work question, then the turn and the composer cleanup. A stage that handles the
   * submit ends it.
   */
  const submitMessage = useCallback(
    async (
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      queuedSubmission?: QueuedDraft,
      submitOptions?: SubmitOptions,
    ) => {
      event.preventDefault();
      const submission = readSubmission({
        text: inputValueRef.current,
        files: attachedFiles,
        scope: draftScopeRef.current,
        newSessionTrigger: newSessionTriggerRef.current,
        project: selectedProject,
      }, queuedSubmission, submitOptions);
      if (!submission) {
        return;
      }

      // `/btw <question>`: checked before the in-flight queue below, since
      // that branch runs before slash-command interception ever would.
      const sideQuestion = sideQuestionOf(submission);
      if (sideQuestion !== null) {
        askSideQuestionAndClear(sessionKey, sideQuestion);
        return;
      }

      // [local] Not for the retry of a refused message: the turn its own send
      // marked is the one that never started.
      if (isLoading && !submission.adoptRetry) {
        await holdForRunningTurn(submission);
        return;
      }

      const command = matchSlashCommand(submission, slashCommands);
      if (command) {
        runSlashCommand(command, submission.content);
        return;
      }

      const uploaded = submission.uploadedAttachments.length > 0
        ? submission.uploadedAttachments
        : await awaitAttachmentUploads(submission.attachments);
      if (!uploaded) {
        return;
      }
      // Built once: the new session row records the same selection the send carries.
      const sendOptions = submission.queued?.options ?? buildSendOptions(submission.content);
      const sessionId = sessionKey ?? await startSession(submission, sendOptions);
      if (!sessionId) {
        return;
      }
      const send: ReadySend = { ...submission, sessionId, uploaded, sendOptions };

      // [local] Whether this send asks to join the session's running process,
      // so the background work keeps running (`adoptsBackground`, for the
      // message actually sent). Asked on every plain send, not only when this
      // client knows of background work: what it knows can be stale, and with
      // no process to join the server simply starts one. The retry of a
      // refused message no longer asks.
      const joins = canJoinRunningProcess(supportsBackgroundAdoption, Boolean(editingAnchorId), submission.content)
        && !submission.adoptRetry;
      // [local] A refused message is always asked about again, whatever this
      // client knows; a send that is asked about and still goes out stops the
      // work unless it joins the process.
      const activity = processingSessionsRef.current?.get(sessionId);
      const asksAboutBackgroundWork = Boolean(activity?.background || submission.adoptRetry);
      if (asksAboutBackgroundWork && !(await sendsOverBackgroundWork(send, activity, joins))) {
        return;
      }

      sendTurn(send, { tasks: activity?.tasks ?? [], joins, stopsWork: asksAboutBackgroundWork && !joins });
      clearAfterSend(send);
    },
    [
      askSideQuestionAndClear,
      attachedFiles,
      awaitAttachmentUploads,
      buildSendOptions,
      clearAfterSend,
      editingAnchorId,
      holdForRunningTurn,
      isLoading,
      runSlashCommand,
      selectedProject,
      sendTurn,
      sendsOverBackgroundWork,
      sessionKey,
      slashCommands,
      startSession,
      supportsBackgroundAdoption,
    ],
  );

  // Chat scopes with a submit still awaiting its uploads or, for a brand-new
  // chat, its session id. The composer does not change until that returns (the
  // text stays), so on a slow server the user submits again — and each extra
  // submit of a new chat allocated its own session and sent it the same first
  // message. [local] A wait on uploads shows on the send key (`uploadWait`) and
  // always ends: a failed or removed upload ends the submit, and the `finally`
  // below releases the scope.
  const submittingScopesRef = useRef(new Set<string>());

  const handleSubmit = useCallback(
    async (
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      queuedSubmission?: QueuedDraft,
      submitOptions?: SubmitOptions,
    ) => {
      const scope = draftScopeRef.current ?? '';
      if (submittingScopesRef.current.has(scope)) {
        // Still cancel the event: an ignored form submit must not reload the page.
        event.preventDefault();
        return;
      }
      submittingScopesRef.current.add(scope);
      try {
        await submitMessage(event, queuedSubmission, submitOptions);
      } finally {
        submittingScopesRef.current.delete(scope);
      }
    },
    [submitMessage],
  );

  // The send menu's entry point: side question never becomes a turn, so it never goes
  // through `submitMessage`; Queue and Send anyway answer the background-work
  // question the menu already asked, so the dialog never opens for them; Steer
  // goes through the submit like Queue does (same upload and validation) and
  // only diverges once the message is ready to leave the composer.
  const handleSendMenuChoice = useCallback(
    async (choice: 'queue' | 'steer' | 'sendNow' | 'sideQuestion' | 'send'): Promise<void> => {
      if (choice === 'sideQuestion') {
        askSideQuestionAndClear(sessionKey, inputValueRef.current);
        return;
      }
      if (choice === 'steer') {
        await handleSubmit(createFakeSubmitEvent(), undefined, { steerIntoTurn: true });
        return;
      }
      // [local] Read at once: the current step is cut short or moved to the background.
      if (choice === 'sendNow') {
        await handleSubmit(createFakeSubmitEvent(), undefined, { steerIntoTurn: true, urgent: true });
        return;
      }
      await handleSubmit(createFakeSubmitEvent(), undefined, { presetBackgroundChoice: choice });
    },
    [askSideQuestionAndClear, handleSubmit, sessionKey],
  );

  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
  }, [handleSubmit]);

  /**
   * [local] The server could not add a message to the session's running
   * process without stopping its background work (`ADOPT_UNAVAILABLE`), and
   * started nothing for it. Used by ChatInterface, which hands it to the
   * realtime handler. The message leaves the transcript and goes back into
   * the composer with its files, the session goes back to its background
   * work, and the background-work question is asked again: stopping that
   * work is the user's call. Returns false for a message this composer did
   * not send, which the handler then reports on its own.
   */
  const handleAdoptRefused = useCallback((sessionId: string, messageId: string): boolean => {
    const refused = pendingAdoptedSendsRef.current.get(messageId);
    if (!refused || refused.sessionKey !== sessionId) {
      return false;
    }
    pendingAdoptedSendsRef.current.delete(messageId);
    removeOptimisticMessage?.(sessionId, refused.rowId);

    // Undo the send's processing mark: no turn runs for this message. The
    // processing entry kept the session's tasks; without any, the run's
    // `complete`, which follows the refusal, settles the session instead.
    const tasks = processingSessionsRef.current?.get(sessionId)?.tasks ?? refused.tasks;
    if (tasks.length > 0) {
      onSessionBackground?.(sessionId, tasks);
    }

    // Ahead of anything typed since, as for a refused queue or an unread steer.
    const withTypedSince = (typedSince: string) => (
      [refused.content, typedSince].filter((part) => part.trim()).join('\n\n')
    );
    if (sessionKeyRef.current !== sessionId) {
      // Another chat is open: the message waits in its own chat's draft.
      // Browser files cannot follow it into a composer that is not open.
      writeDraftText(sessionId, withTypedSince(readDraftText(sessionId)));
      return true;
    }
    const restored = withTypedSince(inputValueRef.current);
    setInput(restored);
    inputValueRef.current = restored;
    setAttachedFiles((current) => [...refused.attachments, ...current.filter((file) => !refused.attachments.includes(file))]);
    writeDraftText(sessionId, restored);
    void handleSubmitRef.current?.(createFakeSubmitEvent(), undefined, {
      retryWithoutAdopting: {
        attachments: refused.attachments,
        uploadedAttachments: refused.uploadedAttachments,
        tasks,
      },
    });
    return true;
  }, [onSessionBackground, removeOptimisticMessage, setInput, setAttachedFiles]);

  /**
   * [local] The server refused a send because a turn was already running
   * (`RUN_IN_PROGRESS`), which happens when Claude started one on its own to
   * report finished background work just before the send arrived. Nothing ran
   * for the message, so it goes into that turn as a message sent mid-reply
   * would (its card waits until Claude reads it; if the turn has ended by
   * then, it is queued as the next message). Anything typed since stays in
   * the composer. Returns false for a message this composer did not send.
   */
  const handleRunInProgress = useCallback((sessionId: string, messageId: string): boolean => {
    const refused = pendingAdoptedSendsRef.current.get(messageId);
    // A slash command is a turn of its own, never read mid-turn.
    if (!refused || refused.sessionKey !== sessionId || isSlashCommandText(refused.content)) {
      return false;
    }
    pendingAdoptedSendsRef.current.delete(messageId);
    removeOptimisticMessage?.(sessionId, refused.rowId);
    // A turn is running: show it as one, whatever this client believed.
    onSessionProcessing?.(sessionId, { statusText: null, canInterrupt: true });
    const steerId = createUuidV4();
    updatePendingSteers((current) => [...current, {
      messageId: steerId,
      sessionKey: sessionId,
      content: refused.content,
      attachments: refused.attachments,
      uploadedAttachments: refused.uploadedAttachments,
      status: 'sending',
    }]);
    sendMessage({
      type: 'chat.steer',
      sessionId,
      messageId: steerId,
      content: refused.content,
      options: { attachments: refused.uploadedAttachments },
    });
    return true;
  }, [onSessionProcessing, removeOptimisticMessage, sendMessage, updatePendingSteers]);

  // The VPS dispatcher owns sending. While the card is visible, periodically
  // reconcile it with the server, so the UI notices when the server claims it
  // or another tab adds to it.
  useEffect(() => {
    if (!sessionKey || !queuedDraft) {
      return;
    }
    let cancelled = false;
    const reconcile = async () => {
      await hydrateChatDrafts();
      if (!cancelled && !readQueuedMessage(sessionKey)) {
        queuedDraftSessionRef.current = sessionKey;
        setQueuedDraft(null);
      }
      // Another tab may have added to the queued message; the card shows what
      // will be sent, so it follows the server's copy.
      const stored = cancelled ? null : restoreQueuedDraft(sessionKey);
      if (stored) {
        setQueuedDraft((card) => {
          if (!card || showsQueuedMessage(card, stored)) {
            return card;
          }
          // This tab's browser files stay with its part of the message, so
          // editing the card still brings them back into the composer.
          return extendsQueuedMessage(card, stored) ? { ...stored, attachments: card.attachments } : stored;
        });
      }
    };
    // [local] Only while the page is shown: a hidden one catches up the moment it is shown (below).
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reconcile();
    }, 5_000);
    // A hidden tab's timers are throttled (to about once a minute after a few
    // minutes), so its card can be far behind; catch up as soon as it is shown.
    const reconcileWhenShown = () => {
      if (document.visibilityState === 'visible') {
        void reconcile();
      }
    };
    document.addEventListener('visibilitychange', reconcileWhenShown);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', reconcileWhenShown);
    };
  }, [queuedDraft, sessionKey]);

  // Editing or deleting the card takes the message off the server's queue at
  // once, before the dispatcher's next poll can send it.
  const editQueuedDraft = useCallback(() => {
    if (!queuedDraft) {
      return;
    }
    if (queuedDraftSessionRef.current) {
      clearQueuedMessage(queuedDraftSessionRef.current);
    }
    setQueuedDraft(null);
    setInput(queuedDraft.content);
    inputValueRef.current = queuedDraft.content;
    setAttachedFiles(queuedDraft.attachments);
    textareaRef.current?.focus();
  }, [queuedDraft, setInput, setAttachedFiles]);

  const deleteQueuedDraft = useCallback(() => {
    if (queuedDraftSessionRef.current) {
      clearQueuedMessage(queuedDraftSessionRef.current);
    }
    setQueuedDraft(null);
  }, []);

  // A voice transcript either fills the input (to edit before sending) or, when the
  // user tapped "stop and send", is submitted straight away. Mirror the value into
  // inputValueRef synchronously so handleSubmit reads the new text, not the stale state.
  const handleVoiceTranscript = useCallback((text: string, send?: boolean) => {
    const base = inputValueRef.current.trim();
    const next = base ? `${base} ${text}` : text;
    setInput(next);
    inputValueRef.current = next;
    if (send) handleSubmitRef.current?.(createFakeSubmitEvent());
  }, [setInput]);

  useEffect(() => {
    inputValueRef.current = input;
  }, [input]);

  // Swap in the open scope's draft, and pick up one that arrives from another
  // device with the hydrated drafts.
  useEffect(() => {
    if (!draftScope) {
      return;
    }

    const restoreDraft = () => {
      const savedInput = readDraftText(draftScope);
      setInputState((previous) => {
        if (previous.scope === draftScope && previous.value === savedInput) {
          return previous;
        }
        inputValueRef.current = savedInput;
        return { scope: draftScope, value: savedInput };
      });
    };

    restoreDraft();
    return subscribeToChatDrafts(restoreDraft);
  }, [draftScope]);

  // Only persist text that was typed for the scope it is about to be written
  // to; see the inputState declaration for why the scope travels with the text.
  useEffect(() => {
    if (!draftScope || inputState.scope !== draftScope) {
      return;
    }
    writeDraftText(draftScope, inputState.value);
  }, [inputState, draftScope]);

  // The card is never written back to storage: the server owns the queued
  // message, and this page's copy of it may already be out of date (sent, or
  // added to from another tab). Queueing appends on the server; editing and
  // deleting clear it there.

  // Switching sessions swaps in that session's queued draft, adjusted during
  // render. Browser File objects are local to the mounted composer, while their
  // already-uploaded descriptors restore from storage and remain sendable.
  const [queuedDraftSessionKey, setQueuedDraftSessionKey] = useState(sessionKey);
  if (sessionKey !== queuedDraftSessionKey) {
    setQueuedDraftSessionKey(sessionKey);
    setQueuedDraft(sessionKey ? restoreQueuedDraft(sessionKey) : null);
  }
  // The ref follows in the same commit as the draft it describes.
  useLayoutEffect(() => {
    queuedDraftSessionRef.current = sessionKey;
  }, [sessionKey]);

  useEffect(() => {
    if (!textareaRef.current) {
      return;
    }
    if (lastAutosizedInputRef.current === input) {
      return;
    }
    // Re-run for restored drafts and programmatic input changes. User typing is
    // already resized in onInput, so this avoids doing the same forced layout twice.
    resizeTextarea(textareaRef.current);
  }, [input, resizeTextarea]);

  // [local] A draft's height depends on the textarea's width. One restored while the composer was
  // hidden (the page opened on Files, Source Control or Shell) measured 0 and stayed one line tall
  // once Chat was shown, clipping the draft; a rotation rewraps it too. So resize whenever the
  // width changes. The height this sets changes no width, so it cannot loop.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    let width = textarea.clientWidth;
    const observer = new ResizeObserver(() => {
      if (textarea.clientWidth === width) {
        return;
      }
      width = textarea.clientWidth;
      resizeTextarea(textarea);
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [resizeTextarea]);

  useEffect(() => {
    if (!textareaRef.current || input.trim()) {
      return;
    }
    textareaRef.current.style.height = 'auto';
    setIsTextareaExpanded(false);
  }, [input]);

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const newValue = event.target.value;
      const cursorPos = event.target.selectionStart;

      setInput(newValue);
      inputValueRef.current = newValue;
      setCursorPosition(cursorPos);

      if (!newValue.trim()) {
        event.target.style.height = 'auto';
        setIsTextareaExpanded(false);
        resetCommandMenuState();
        return;
      }

      handleCommandInputChange(newValue, cursorPos);
    },
    [handleCommandInputChange, resetCommandMenuState, setCursorPosition, setInput],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter') {
        const endedJustNow =
          performance.now() - lastCompositionEndAtRef.current < SAFARI_IME_RACE_WINDOW_MS;
        if (event.nativeEvent.isComposing || isComposingRef.current || endedJustNow) {
          return;
        }

        // Option/Alt+Enter asks a side question in every state (loading,
        // background, idle) and even with the command menu or file-mention
        // dropdown open, so this has to run ahead of
        // `handleCommandMenuKeyDown`/`handleFileMentionsKeyDown` below: both
        // consume a plain Enter to select their highlighted entry and never
        // check altKey, so they would otherwise run the highlighted command
        // or mention instead of asking the side question.
        if (event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          askSideQuestionAndClear(sessionKey, inputValueRef.current);
          return;
        }
      }

      if (handleCommandMenuKeyDown(event)) {
        return;
      }

      if (handleFileMentionsKeyDown(event)) {
        return;
      }

      if (handleHistoryKeyDown(event)) {
        return;
      }

      if (event.key === 'Tab' && !showFileDropdown && !showCommandMenu) {
        event.preventDefault();
        cyclePermissionMode();
        return;
      }

      if (event.key === 'Enter') {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
          event.preventDefault();
          handleSubmit(event);
        } else if (
          !event.shiftKey
          && !event.ctrlKey
          && !event.metaKey
          && !sendByCtrlEnter
          // Submitting on plain Enter strands the newline on a soft keyboard:
          // the return key is the only Enter, and no Shift exists to combine
          // with it. The send button still submits.
          && !isSoftKeyboardEnvironment()
        ) {
          event.preventDefault();
          handleSubmit(event);
        }
      }
    },
    [
      askSideQuestionAndClear,
      cyclePermissionMode,
      handleCommandMenuKeyDown,
      handleFileMentionsKeyDown,
      handleHistoryKeyDown,
      handleSubmit,
      sendByCtrlEnter,
      sessionKey,
      showCommandMenu,
      showFileDropdown,
    ],
  );

  const handleTextareaClick = useCallback(
    (event: MouseEvent<HTMLTextAreaElement>) => {
      setCursorPosition(event.currentTarget.selectionStart);
    },
    [setCursorPosition],
  );

  const handleTextareaInput = useCallback(
    (event: FormEvent<HTMLTextAreaElement>) => {
      const target = event.currentTarget;
      resizeTextarea(target);
      setCursorPosition(target.selectionStart);
      syncInputOverlayScroll(target);
    },
    [resizeTextarea, setCursorPosition, syncInputOverlayScroll],
  );

  const handleClearInput = useCallback(() => {
    setInput('');
    inputValueRef.current = '';
    resetCommandMenuState();
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.focus();
    }
    setIsTextareaExpanded(false);
  }, [resetCommandMenuState, setInput]);

  const handleAbortSession = useCallback(() => {
    if (!canAbortSession) {
      return;
    }

    const targetSessionId = selectedSession?.id || currentSessionId || null;
    if (!targetSessionId) {
      console.warn('Abort requested but no session ID is available.');
      return;
    }

    // The backend resolves the provider from the session row, so no provider
    // field is needed here.
    sendMessage({
      type: 'chat.abort',
      sessionId: targetSessionId,
    });
  }, [canAbortSession, currentSessionId, selectedSession?.id, sendMessage]);

  const handleGrantToolPermission = useCallback(
    (suggestion: { entry: string; toolName: string }) => {
      if (!suggestion || provider !== 'claude') {
        return { success: false };
      }
      return grantClaudeToolPermission(suggestion.entry);
    },
    [provider],
  );

  const handlePermissionDecision = useCallback(
    (
      requestIds: string | string[],
      decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
    ) => {
      const ids = Array.isArray(requestIds) ? requestIds : [requestIds];
      const validIds = ids.filter(Boolean);
      if (validIds.length === 0) {
        return;
      }

      validIds.forEach((requestId) => {
        sendMessage({
          type: 'chat.permission-response',
          requestId,
          allow: Boolean(decision?.allow),
          updatedInput: decision?.updatedInput,
          message: decision?.message,
          rememberEntry: decision?.rememberEntry,
        });
      });

      setPendingPermissionRequests((previous) =>
        previous.filter((request) => !validIds.includes(request.requestId)),
      );
    },
    [sendMessage, setPendingPermissionRequests],
  );

  /** Loads an already-sent message back into the composer to be replaced. */
  const beginEditMessage = useCallback((message: ChatMessage) => {
    if (!message.transcriptAnchorId) return;
    setEditingAnchorId(message.transcriptAnchorId);
    setInput(message.content || '');
    inputValueRef.current = message.content || '';
    textareaRef.current?.focus();
  }, [setInput]);

  const cancelEditMessage = useCallback(() => {
    setEditingAnchorId(null);
    setInput('');
    inputValueRef.current = '';
  }, [setInput]);

  return {
    input,
    setInput,
    editingAnchorId,
    beginEditMessage,
    cancelEditMessage,
    textareaRef,
    inputHighlightRef,
    isTextareaExpanded,
    slashCommandsCount,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    showFileDropdown,
    filteredFiles: filteredFiles as MentionableFile[],
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    attachedFiles,
    setAttachedFiles,
    attachmentUploads,
    uploadWait,
    removeAttachment,
    attachmentRejections,
    dismissAttachmentRejections,
    getRootProps,
    getInputProps,
    isDragActive,
    openAttachmentPicker,
    handleSubmit,
    handleSendMenuChoice,
    backgroundSendPrompt,
    resolveBackgroundSendPrompt,
    queuedDraft,
    editQueuedDraft,
    deleteQueuedDraft,
    pendingSteers: visiblePendingSteers,
    reconcileSteersWithHistory,
    handleSteerOutcome,
    // [local] Takes back an unread steered message.
    withdrawSteer,
    adoptsBackground,
    handleAdoptRefused,
    // [local] A send refused because a turn had just started goes into it.
    handleRunInProgress,
    handleVoiceTranscript,
    handleInputChange,
    handleKeyDown,
    handlePaste,
    handleTextareaClick,
    handleTextareaInput,
    syncInputOverlayScroll,
    handleClearInput,
    handleAbortSession,
    handlePermissionDecision,
    handleGrantToolPermission,
    commandModalPayload,
    closeCommandModal,
  };
}
