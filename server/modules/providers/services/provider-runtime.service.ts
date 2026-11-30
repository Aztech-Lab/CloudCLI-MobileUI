import { createLiveToolUseResultProjector } from '@/shared/message-unification.js';
import { errorMessage } from '@/shared/utils.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import {
  createProjectFolderError,
  createProjectFolderErrorMessage,
  findProjectFolderProblem,
  projectFolderOf,
} from '@/modules/providers/services/project-folder.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { transcriptNotes } from '@/modules/providers/services/transcript-notes.service.js';
import type { IProvider } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  BackgroundTaskSummary,
  LLMProvider,
  ProviderPermissionDecision,
  ProviderRunFunction,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SideQuestionOutcome,
  SideQuestionRequest,
  SideQuestionSink,
} from '@/shared/types.js';

type ProviderRuntimeServiceDependencies = {
  listProviders(): IProvider[];
  resolveProvider(provider: string): IProvider;
  resolveProviderSessionId(sessionId: string | null | undefined): string | null;
  /** [local] See ProviderRuntimeContext.getSessionWorkspaceRoots. */
  getSessionWorkspaceRoots(sessionId: string | null | undefined): string[];
  resolveResumeModel(
    provider: LLMProvider,
    sessionId: string | undefined,
    requestedModel?: string | null,
  ): Promise<string | undefined>;
  getProviderModels: typeof providerModelsService.getProviderModels;
  /** [local] See ProviderRuntimeContext.recordTranscriptNote. */
  recordTranscriptNote: NonNullable<ProviderRuntimeContext['recordTranscriptNote']>;
  /**
   * Builds the SDK query for a side-question run. Production leaves this
   * unset so the runtime uses the SDK's own; tests supply a scripted stream.
   */
  createQuery?: ProviderRuntimeContext['createQuery'];
};

const defaultDependencies: ProviderRuntimeServiceDependencies = {
  listProviders: () => providerRegistry.listProviders(),
  resolveProvider: (provider) => providerRegistry.resolveProvider(provider),
  resolveProviderSessionId: (sessionId) => sessionsService.resolveProviderSessionId(sessionId),
  getSessionWorkspaceRoots: (sessionId) => sessionsService.getSessionWorkspaceRoots(sessionId),
  resolveResumeModel: (provider, sessionId, requestedModel) =>
    providerModelsService.resolveResumeModel(provider, sessionId, requestedModel),
  getProviderModels: (provider) => providerModelsService.getProviderModels(provider),
  recordTranscriptNote: (note) => transcriptNotes.record(note),
};

/**
 * Creates the application-facing provider runtime dispatcher.
 *
 * The provider registry owns each concrete runtime. This service supplies the
 * registry-backed model/session lookups at execution time so runtime adapters
 * never import services that resolve back through the registry.
 */
export function createProviderRuntimeService(
  dependencyOverrides: Partial<ProviderRuntimeServiceDependencies> = {},
) {
  const dependencies = { ...defaultDependencies, ...dependencyOverrides };

  const createRuntimeContext = (
    provider: IProvider,
  ): ProviderRuntimeContext => {
    // One per run: a structured result keeps only the fields the client reads
    // for its tool, and the call naming the tool came earlier in the stream.
    const projectToolUseResults = createLiveToolUseResultProjector();
    return {
      resolveProviderSessionId: dependencies.resolveProviderSessionId,
      getSessionWorkspaceRoots: dependencies.getSessionWorkspaceRoots,
      resolveResumeModel: (sessionId, requestedModel) =>
        dependencies.resolveResumeModel(provider.id, sessionId, requestedModel),
      getProviderModels: async () => dependencies.getProviderModels(provider.id),
      normalizeMessage: (raw, sessionId) => projectToolUseResults(provider.sessions.normalizeMessage(raw, sessionId)),
      recordTranscriptNote: dependencies.recordTranscriptNote,
      async isProviderInstalled() {
        try {
          return (await provider.auth.getStatus()).installed;
        } catch {
          // Preserve the runtime's original error when installation probing fails.
          return true;
        }
      },
    };
  };

  // Every provider run (chat turns, queued and scheduled messages, the agent
  // API, commit messages) passes here, so the project folder is checked once,
  // before any provider spawns its CLI in it. A missing folder is reported on
  // the run's writer in the person's language, and the caller is refused.
  const run = async (
    providerName: LLMProvider,
    command: string,
    options: AnyRecord,
    writer: ProviderRuntimeWriter,
  ): Promise<unknown> => {
    const provider = dependencies.resolveProvider(providerName);
    const problem = await findProjectFolderProblem(projectFolderOf(options));
    if (problem) {
      writer.send(createProjectFolderErrorMessage(problem, provider.id, options.sessionId ?? null));
      throw createProjectFolderError(problem);
    }
    return provider.runtime.run(command, options, writer, createRuntimeContext(provider));
  };

  return {
    run,

    hasRuntime(providerName: string): boolean {
      try {
        return Boolean(dependencies.resolveProvider(providerName).runtime);
      } catch {
        return false;
      }
    },

    getRunner(provider: LLMProvider): ProviderRunFunction {
      return (command, options, writer) => run(provider, command, options, writer);
    },

    async abort(providerName: LLMProvider, sessionId: string): Promise<boolean> {
      return Boolean(await dependencies.resolveProvider(providerName).runtime.abort(sessionId));
    },

    async stopBackgroundTask(providerName: LLMProvider, sessionId: string, taskId: string): Promise<boolean> {
      // A runtime that never holds background work has no task to stop.
      const { runtime } = dependencies.resolveProvider(providerName);
      return Boolean(await runtime.stopBackgroundTask?.(sessionId, taskId));
    },

    // [local] "Stop all background work".
    async stopAllBackgroundWork(providerName: LLMProvider, sessionId: string): Promise<boolean> {
      const { runtime } = dependencies.resolveProvider(providerName);
      return Boolean(await runtime.stopAllBackgroundWork?.(sessionId));
    },

    async steer(providerName: LLMProvider, sessionId: string, command: string, options: AnyRecord): Promise<boolean> {
      // A runtime that cannot write into a running turn has nothing to steer.
      const { runtime } = dependencies.resolveProvider(providerName);
      return Boolean(await runtime.steer?.(sessionId, command, options));
    },

    // [local] Withdraw an unread steered message.
    async cancelSteer(providerName: LLMProvider, sessionId: string, messageId: string): Promise<boolean> {
      const { runtime } = dependencies.resolveProvider(providerName);
      return Boolean(await runtime.cancelSteer?.(sessionId, messageId));
    },

    // [local] "Move to background" for a running foreground tool call.
    async backgroundTask(providerName: LLMProvider, sessionId: string, toolUseId?: string): Promise<boolean> {
      const { runtime } = dependencies.resolveProvider(providerName);
      return Boolean(await runtime.backgroundTask?.(sessionId, toolUseId));
    },

    hasBackgroundWork(sessionId: string): boolean {
      return dependencies.listProviders().some((provider) =>
        (provider.runtime.listBackgroundWork?.() ?? []).some((entry) => entry.sessionId === sessionId));
    },

    // [local] Every session's outstanding background work, across providers:
    // the subscribe ack, the restart ledger and the health summary read it.
    listBackgroundWork(): Array<{ sessionId: string; tasks: BackgroundTaskSummary[] }> {
      return dependencies.listProviders().flatMap((provider) => provider.runtime.listBackgroundWork?.() ?? []);
    },

    // [local] One session's outstanding background tasks.
    listBackgroundTasks(sessionId: string): BackgroundTaskSummary[] {
      return dependencies.listProviders().flatMap((provider) =>
        (provider.runtime.listBackgroundWork?.() ?? [])
          .filter((entry) => entry.sessionId === sessionId)
          .flatMap((entry) => entry.tasks));
    },

    resolveToolApproval(requestId: string, decision: ProviderPermissionDecision): void {
      for (const provider of dependencies.listProviders()) {
        provider.runtime.permissions?.resolve(requestId, decision);
      }
    },

    getPendingApprovalsForSession(sessionId: string): unknown[] {
      return dependencies.listProviders().flatMap(
        (provider) => provider.runtime.permissions?.listPending(sessionId) ?? [],
      );
    },

    async askSideQuestion(
      providerName: LLMProvider,
      request: SideQuestionRequest,
      sink: SideQuestionSink,
    ): Promise<SideQuestionOutcome> {
      try {
        const provider = dependencies.resolveProvider(providerName);
        // A side question may fork a process in the project folder too.
        const problem = await findProjectFolderProblem(request.projectPath);
        if (problem) {
          return { status: 'error', error: problem.message, answer: '' };
        }
        const context: ProviderRuntimeContext = {
          ...createRuntimeContext(provider),
          createQuery: dependencies.createQuery,
        };

        if (provider.runtime.askSideQuestion) {
          return await provider.runtime.askSideQuestion(request, sink, context);
        }

        // No runtime support: name it and stop, instead of guessing at an answer.
        return { status: 'error', error: `Provider "${providerName}" has no side questions.`, answer: '' };
      } catch (error) {
        return { status: 'error', error: errorMessage(error), answer: '' };
      }
    },
  };
}

export const providerRuntimeService = createProviderRuntimeService();
