import type { ToolUseResultSummary } from '@/shared/types';

/*
 * The `bashEditDiff` Claude Code records on a Bash result: what the command changed on disk.
 * Read here once for its two readers: tools/BashEditDiff.tsx draws it under the command, and
 * utils/transcriptTurns.ts counts it into the turn's files card, so a change made through
 * `sed -i` or a heredoc is listed like one made through Edit.
 */

export type BashEditDiffHunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Unified-diff lines, each prefixed with ' ', '-', '+' or '\' (a "No newline" marker). */
  lines: string[];
};

export type BashEditDiffFile = {
  filePath: string;
  hunks: BashEditDiffHunk[];
  created: boolean;
  deleted: boolean;
};

export type BashEditDiffData = {
  files: BashEditDiffFile[];
  /** Changed files with no diff to draw: the CLI's own count plus any dropped by MAX_RENDERED_FILES. */
  moreFiles: number;
  /** The paths behind `moreFiles`: `changedFiles` entries that have no block of their own. */
  undiffedPaths: string[];
  /** The CLI could not diff all or part of the change. */
  unavailable: boolean;
  /** Another command changed the repository while this one ran, so either may own a change. */
  shared: boolean;
  /** A lone tree-rewriting git command (checkout, stash, pull, reset…) the CLI does not diff. */
  skipped: boolean;
};

// Claude Code itself stops at 5 files. This cap only matters for a payload that did not come
// from the CLI.
const MAX_RENDERED_FILES = 20;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

function readHunk(value: unknown): BashEditDiffHunk | null {
  if (!isRecord(value) || !Array.isArray(value.lines)) {
    return null;
  }

  return {
    oldStart: readCount(value.oldStart),
    oldLines: readCount(value.oldLines),
    newStart: readCount(value.newStart),
    newLines: readCount(value.newLines),
    lines: value.lines.filter((line): line is string => typeof line === 'string'),
  };
}

function readFile(value: unknown): BashEditDiffFile | null {
  if (!isRecord(value) || typeof value.filePath !== 'string' || !value.filePath) {
    return null;
  }

  // An empty list is a real empty file; a missing list, or one with nothing
  // readable in it, says nothing about the file, so it is not drawn as empty.
  if (!Array.isArray(value.hunks)) {
    return null;
  }
  const hunks = value.hunks.map(readHunk).filter((hunk): hunk is BashEditDiffHunk => hunk !== null);
  if (value.hunks.length > 0 && hunks.length === 0) {
    return null;
  }

  return {
    filePath: value.filePath,
    hunks,
    created: value.created === true,
    deleted: value.deleted === true,
  };
}

/**
 * Reads the `bashEditDiff` Claude Code records on a Bash result in `auto` and
 * `bypassPermissions` modes (or when `bashEditDiffEnabled` turns it on).
 *
 * The server passes the diff on as Claude Code wrote it, only checking that it
 * is an object, so its inside is still untrusted JSON (from the transcript on
 * disk or the live SDK frame): anything without the documented shape is
 * dropped rather than drawn. Returns null when there is nothing to show — no
 * field, or a diff with no files and no flag to explain — so a Bash row without
 * one renders exactly as it did before.
 */
export function readBashEditDiff(toolUseResult: ToolUseResultSummary | undefined): BashEditDiffData | null {
  const diff = toolUseResult?.bashEditDiff;
  if (!diff) {
    return null;
  }

  // The CLI records `{ files: [], moreFiles: 0, skipped: true }` and nothing
  // else for the git commands it does not diff, and prints only that it skipped.
  if (diff.skipped === true) {
    return { files: [], moreFiles: 0, undiffedPaths: [], unavailable: false, shared: false, skipped: true };
  }

  const files: BashEditDiffFile[] = [];
  let droppedFiles = 0;
  for (const entry of Array.isArray(diff.files) ? diff.files : []) {
    const file = readFile(entry);
    if (!file) {
      continue;
    }
    if (files.length >= MAX_RENDERED_FILES) {
      droppedFiles += 1;
      continue;
    }
    files.push(file);
  }

  const moreFiles = readCount(diff.moreFiles) + droppedFiles;
  const unavailable = diff.unavailable === true;
  const shared = diff.shared === true;
  if (files.length === 0 && moreFiles === 0 && !unavailable && !shared) {
    return null;
  }

  const diffedPaths = new Set(files.map((file) => file.filePath));
  const undiffedPaths = moreFiles > 0 && Array.isArray(diff.changedFiles)
    ? [...new Set(diff.changedFiles.filter(
      (path): path is string => typeof path === 'string' && path !== '' && !diffedPaths.has(path),
    ))]
    : [];

  return { files, moreFiles, undiffedPaths, unavailable, shared, skipped: false };
}
