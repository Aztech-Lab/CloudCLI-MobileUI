import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { projectsDb } from '@/modules/database/index.js';
import { AppError } from '@/shared/utils.js';

type TaskMasterTask = {
  status?: string;
  subtasks?: Array<{
    status?: string;
  }>;
};

type TaskMasterMetadata =
  | {
      taskCount: number;
      subtaskCount: number;
      completed: number;
      pending: number;
      inProgress: number;
      review: number;
      completionPercentage: number;
      lastModified: string;
    }
  | {
      error: string;
    }
  | null;

type TaskMasterDetectionResult = {
  hasTaskmaster: boolean;
  hasEssentialFiles?: boolean;
  files?: Record<string, boolean>;
  metadata?: TaskMasterMetadata;
  path?: string;
  reason?: string;
};

type NormalizedTaskMasterInfo = {
  hasTaskmaster: boolean;
  hasEssentialFiles: boolean;
  metadata: TaskMasterMetadata;
  status: 'configured' | 'not-configured';
};

type GetProjectTaskMasterByIdResult = {
  projectId: string;
  projectPath: string;
  taskmaster: NormalizedTaskMasterInfo;
};

type GetProjectTaskMasterDependencies = {
  resolveProjectPathById: (projectId: string) => string | null;
  detectTaskMasterFolder: (projectPath: string) => Promise<TaskMasterDetectionResult>;
};

type GetProjectTaskMasterResolver = (projectId: string) => Promise<GetProjectTaskMasterByIdResult | null>;

function extractTasksFromJson(tasksData: unknown): TaskMasterTask[] {
  if (!tasksData || typeof tasksData !== 'object') {
    return [];
  }

  const legacyTasks = (tasksData as { tasks?: unknown }).tasks;
  if (Array.isArray(legacyTasks)) {
    return legacyTasks as TaskMasterTask[];
  }

  const taggedTaskCollections: TaskMasterTask[] = [];
  for (const tagValue of Object.values(tasksData)) {
    if (!tagValue || typeof tagValue !== 'object') {
      continue;
    }

    const tagTasks = (tagValue as { tasks?: unknown }).tasks;
    if (Array.isArray(tagTasks)) {
      taggedTaskCollections.push(...(tagTasks as TaskMasterTask[]));
    }
  }

  return taggedTaskCollections;
}

const TASKS_FILE = 'tasks/tasks.json';
const KEY_FILES = [TASKS_FILE, 'config.json'];

type TaskCounts = {
  total: number;
  subtotalTasks: number;
  byStatus: Record<string, number>;
  subtaskByStatus: Record<string, number>;
};

function tallyStatus(counts: Record<string, number>, status: string | undefined): void {
  const normalizedStatus = status || 'pending';
  counts[normalizedStatus] = (counts[normalizedStatus] || 0) + 1;
}

function countTasks(tasks: TaskMasterTask[]): TaskCounts {
  return tasks.reduce(
    (accumulator, currentTask) => {
      accumulator.total += 1;
      tallyStatus(accumulator.byStatus, currentTask.status);
      const subtasks = Array.isArray(currentTask.subtasks) ? currentTask.subtasks : [];
      subtasks.forEach((subtask) => {
        accumulator.subtotalTasks += 1;
        tallyStatus(accumulator.subtaskByStatus, subtask.status);
      });
      return accumulator;
    },
    { total: 0, subtotalTasks: 0, byStatus: {}, subtaskByStatus: {} } as TaskCounts,
  );
}

/** Task counts and progress of a tasks.json, or an error entry when it cannot be read or parsed. */
async function readTaskMetadata(tasksPath: string): Promise<TaskMasterMetadata> {
  try {
    const tasksContent = await readFile(tasksPath, 'utf8');
    const stats = countTasks(extractTasksFromJson(JSON.parse(tasksContent) as unknown));
    const tasksStat = await stat(tasksPath);
    return {
      taskCount: stats.total,
      subtaskCount: stats.subtotalTasks,
      completed: stats.byStatus.done || 0,
      pending: stats.byStatus.pending || 0,
      inProgress: stats.byStatus['in-progress'] || 0,
      review: stats.byStatus.review || 0,
      completionPercentage: stats.total > 0 ? Math.round(((stats.byStatus.done || 0) / stats.total) * 100) : 0,
      lastModified: tasksStat.mtime.toISOString(),
    };
  } catch (parseError) {
    console.warn('Failed to parse tasks.json:', (parseError as Error).message);
    return {
      error: 'Failed to parse tasks.json',
    };
  }
}

/** Why `.taskmaster` cannot be used, or null when it is a directory. Other stat errors propagate. */
async function checkTaskMasterDirectory(taskMasterPath: string): Promise<TaskMasterDetectionResult | null> {
  try {
    const taskMasterStats = await stat(taskMasterPath);
    return taskMasterStats.isDirectory()
      ? null
      : { hasTaskmaster: false, reason: '.taskmaster exists but is not a directory' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hasTaskmaster: false, reason: '.taskmaster directory not found' };
    }
    throw error;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function detectTaskMasterFolder(projectPath: string): Promise<TaskMasterDetectionResult> {
  try {
    const taskMasterPath = path.join(projectPath, '.taskmaster');
    const unusableReason = await checkTaskMasterDirectory(taskMasterPath);
    if (unusableReason) {
      return unusableReason;
    }

    const fileStatus: Record<string, boolean> = {};
    for (const fileName of KEY_FILES) {
      fileStatus[fileName] = await fileExists(path.join(taskMasterPath, fileName));
    }

    return {
      hasTaskmaster: true,
      hasEssentialFiles: fileStatus[TASKS_FILE],
      files: fileStatus,
      metadata: fileStatus[TASKS_FILE] ? await readTaskMetadata(path.join(taskMasterPath, TASKS_FILE)) : null,
      path: taskMasterPath,
    };
  } catch (error) {
    console.error('Error detecting TaskMaster folder:', error);
    return {
      hasTaskmaster: false,
      reason: `Error checking directory: ${(error as Error).message}`,
    };
  }
}

function normalizeTaskMasterInfo(taskMasterResult: TaskMasterDetectionResult | null = null): NormalizedTaskMasterInfo {
  const hasTaskmaster = Boolean(taskMasterResult?.hasTaskmaster);
  const hasEssentialFiles = Boolean(taskMasterResult?.hasEssentialFiles);

  return {
    hasTaskmaster,
    hasEssentialFiles,
    metadata: taskMasterResult?.metadata ?? null,
    status: hasTaskmaster && hasEssentialFiles ? 'configured' : 'not-configured',
  };
}

const defaultDependencies: GetProjectTaskMasterDependencies = {
  resolveProjectPathById: (projectId: string): string | null => projectsDb.getProjectPathById(projectId),
  detectTaskMasterFolder,
};

export async function getProjectTaskMasterById(
  projectId: string,
  dependencies: GetProjectTaskMasterDependencies = defaultDependencies,
): Promise<GetProjectTaskMasterByIdResult | null> {
  const projectPath = dependencies.resolveProjectPathById(projectId);
  if (!projectPath) {
    return null;
  }

  const taskMasterResult = await dependencies.detectTaskMasterFolder(projectPath);
  return {
    projectId,
    projectPath,
    taskmaster: normalizeTaskMasterInfo(taskMasterResult),
  };
}

export async function getProjectTaskMaster(
  projectId: string,
  resolveById: GetProjectTaskMasterResolver = getProjectTaskMasterById,
): Promise<GetProjectTaskMasterByIdResult> {
  const normalizedProjectId = projectId.trim();
  if (!normalizedProjectId) {
    throw new AppError('projectId is required', {
      code: 'PROJECT_ID_REQUIRED',
      statusCode: 400,
    });
  }

  const taskMasterDetails = await resolveById(normalizedProjectId);
  if (!taskMasterDetails) {
    throw new AppError('Project not found', {
      code: 'PROJECT_NOT_FOUND',
      statusCode: 404,
    });
  }

  return taskMasterDetails;
}
