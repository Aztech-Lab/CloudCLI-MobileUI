import { promises as fs } from 'node:fs';

import { AppError, createNormalizedMessage } from '@/shared/utils.js';
import type { AnyRecord, LLMProvider, NormalizedMessage } from '@/shared/types.js';

/**
 * The project folder a provider run starts its CLI in, checked before any
 * provider spawns. A folder that is gone (most often an external drive that is
 * not mounted) otherwise fails deep inside the spawn with ENOENT on the cwd,
 * which the Claude SDK reports as "Claude Code native binary not found".
 *
 * The folder is external input (the session row, the client's options), so it
 * is validated here, once, for every provider: the filesystem path must exist
 * and be a directory.
 */

export const PROJECT_FOLDER_UNAVAILABLE_ERROR_CODE = 'PROJECT_FOLDER_UNAVAILABLE';

/** The client translates each as `chat:errors.<code>`, with `{{folder}}`; the English text is the fallback. */
const PROBLEMS = {
  project_folder_missing: (folder: string) => `Project folder ${folder} not found. Is the drive mounted?`,
  project_folder_not_directory: (folder: string) => `Project path ${folder} is not a folder.`,
} as const;

type ProjectFolderProblemCode = keyof typeof PROBLEMS;

export type ProjectFolderProblem = {
  errorCode: ProjectFolderProblemCode;
  folder: string;
  message: string;
};

// What stat reports for a path that does not exist (ENOTDIR: a parent is a file).
const MISSING_PATH_CODES = new Set(['ENOENT', 'ENOTDIR']);

/**
 * Where the runtimes start the CLI: `cwd`, else `projectPath`. Null when the
 * caller named neither, and the runtime falls back to the server's own folder.
 */
export function projectFolderOf(options: AnyRecord): string | null {
  const folder = options.cwd || options.projectPath;
  return typeof folder === 'string' && folder ? folder : null;
}

async function classifyFolder(folder: string): Promise<ProjectFolderProblemCode | null> {
  const stats = await fs.stat(folder).catch((error: NodeJS.ErrnoException) => {
    if (MISSING_PATH_CODES.has(error.code ?? '')) {
      return null;
    }
    throw error;
  });
  if (!stats) {
    return 'project_folder_missing';
  }
  return stats.isDirectory() ? null : 'project_folder_not_directory';
}

/**
 * What is wrong with the folder, or null when it is a directory (or no folder
 * was named at all).
 */
export async function findProjectFolderProblem(folder: string | null): Promise<ProjectFolderProblem | null> {
  if (!folder) {
    return null;
  }
  const errorCode = await classifyFolder(folder);
  return errorCode ? { errorCode, folder, message: PROBLEMS[errorCode](folder) } : null;
}

/** The transcript row that tells the person which folder is missing, in their language. */
export function createProjectFolderErrorMessage(
  problem: ProjectFolderProblem,
  provider: LLMProvider,
  sessionId: string | null,
): NormalizedMessage {
  return createNormalizedMessage({
    kind: 'error',
    content: problem.message,
    errorCode: problem.errorCode,
    errorParams: { folder: problem.folder },
    sessionId,
    provider,
  });
}

/** The refusal a caller sees: nothing was spawned. */
export function createProjectFolderError(problem: ProjectFolderProblem): AppError {
  return new AppError(problem.message, {
    code: PROJECT_FOLDER_UNAVAILABLE_ERROR_CODE,
    statusCode: 422,
    details: problem,
  });
}
