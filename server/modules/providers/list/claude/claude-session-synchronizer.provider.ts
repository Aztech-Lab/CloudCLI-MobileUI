import os from 'node:os';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';
import { readFileLines } from '@/shared/file-lines.js';
import {
  buildLookupMap,
  extractFirstValidJsonlData,
  findFilesRecursivelyCreatedAfter,
  normalizeSessionName,
  readFileTimestamps,
} from '@/shared/utils.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

/**
 * The transcript rows that can title a session, most preferred first. The
 * marker is the type as JSON writes it; a row without one is never a title
 * row, so it is not parsed.
 */
const TITLE_SOURCES = [
  { type: 'custom-title', field: 'customTitle' },
  { type: 'ai-title', field: 'aiTitle' },
  { type: 'last-prompt', field: 'lastPrompt' },
].map((source) => ({ ...source, marker: JSON.stringify(source.type) }));

type ParsedSession = {
  sessionId: string;
  projectPath: string;
  sessionName?: string;
};

/**
 * Session indexer for Claude transcript artifacts.
 */
export class ClaudeSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'claude' as const;
  private readonly claudeHome = path.join(os.homedir(), '.claude');

  /**
   * Returns true when a JSONL file is a subagent transcript or tool result
   * rather than a top-level session.
   *
   * Claude stores subagent transcripts under a `subagents/` directory and
   * tool results under a `tool-results/` directory, e.g.
   * `~/.claude/projects/<encoded-cwd>/<session-id>/subagents/agent-<id>.jsonl`.
   * Those files repeat the parent session's `sessionId`, so indexing them as
   * standalone sessions overwrites the parent row's `jsonl_path` and corrupts
   * the main session record. The recursive scan in `synchronize()` reaches
   * them, so both entry points must skip them.
   */
  private isSubagentTranscript(filePath: string): boolean {
    const pathParts = path.normalize(filePath).split(path.sep);
    return pathParts.includes('subagents') || pathParts.includes('tool-results');
  }

  /**
   * Scans ~/.claude/projects and upserts discovered sessions into DB.
   */
  async synchronize(since?: Date): Promise<number> {
    const historyNames = this.historyNames();
    const files = await findFilesRecursivelyCreatedAfter(
      path.join(this.claudeHome, 'projects'),
      '.jsonl',
      since ?? null
    );

    let processed = 0;
    for (const filePath of files) {
      if (this.isSubagentTranscript(filePath)) {
        continue;
      }

      const parsed = await this.processSessionFile(filePath, historyNames);
      if (!parsed) {
        continue;
      }

      const timestamps = await readFileTimestamps(filePath);
      sessionsDb.createSession(
        parsed.sessionId,
        this.provider,
        parsed.projectPath,
        parsed.sessionName,
        timestamps.createdAt,
        timestamps.updatedAt,
        filePath
      );
      processed += 1;
    }

    return processed;
  }

  /**
   * Parses and upserts one Claude session JSONL file.
   */
  async synchronizeFile(filePath: string): Promise<string | null> {
    if (!filePath.endsWith('.jsonl')) {
      return null;
    }
    if (this.isSubagentTranscript(filePath)) {
      return null;
    }

    const parsed = await this.processSessionFile(filePath, this.historyNames());
    if (!parsed) {
      return null;
    }

    const timestamps = await readFileTimestamps(filePath);
    return sessionsDb.createSession(
      parsed.sessionId,
      this.provider,
      parsed.projectPath,
      parsed.sessionName,
      timestamps.createdAt,
      timestamps.updatedAt,
      filePath
    );
  }

  /**
   * The prompt history's session names, read once per scan and only when a
   * session has no name of its own. The watcher syncs a live session's
   * transcript every few seconds, and a session the app created always has
   * one: reading the whole history for it cost about 13 ms of CPU each time.
   */
  private historyNames(): () => Promise<Map<string, string>> {
    let names: Promise<Map<string, string>> | null = null;
    return () => {
      names ??= buildLookupMap(path.join(this.claudeHome, 'history.jsonl'), 'sessionId', 'display');
      return names;
    };
  }

  /**
   * Extracts session metadata from one Claude JSONL session file.
   */
  private async processSessionFile(
    filePath: string,
    historyNames: () => Promise<Map<string, string>>
  ): Promise<ParsedSession | null> {
    const parsed = await extractFirstValidJsonlData(filePath, (rawData) => {
      const data = rawData as Record<string, unknown>;
      const sessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined;
      const projectPath = typeof data.cwd === 'string' ? data.cwd : undefined;

      if (!sessionId || !projectPath) {
        return null;
      }

      return {
        sessionId,
        projectPath,
      };
    });

    if (!parsed) {
      return null;
    }

    // A transcript a session's context was cleared off stays on disk as an
    // earlier part of that conversation. Re-indexing it would list it as a
    // session of its own — and for a session discovered from disk, whose app
    // id is that transcript's id, it would hand the row back to the context
    // the user cleared.
    if (sessionsDb.isProviderSessionSuperseded(parsed.sessionId, this.provider)) {
      // Cleared before this file was ever indexed: its path is not on record
      // yet, and the history reader needs it to show that part.
      sessionsDb.recordSupersededTranscriptPath(parsed.sessionId, this.provider, filePath);
      return null;
    }

    // App-created sessions are keyed by an app id, so disk-discovered provider
    // ids must be resolved through the provider-id mapping first.
    const existingSession = sessionsDb.getSessionByProviderSessionId(parsed.sessionId)
      ?? sessionsDb.getSessionById(parsed.sessionId);
    const existingSessionName = existingSession?.custom_name;
    if (existingSessionName && existingSessionName !== 'Untitled Claude Session') {
      return {
        ...parsed,
        sessionName: normalizeSessionName(existingSessionName, 'Untitled Claude Session'),
      };
    }

    let sessionName = await this.extractSessionTitle(filePath, parsed.sessionId);
    if (!sessionName) {
      sessionName = (await historyNames()).get(parsed.sessionId);
    }

    return {
      ...parsed,
      sessionName: normalizeSessionName(sessionName, 'Untitled Claude Session'),
    };
  }

  /**
   * Returns the best available title for one session from its transcript.
   *
   * Scans forward keeping the last match of each title row, then prefers
   * `custom-title` (a manual `/rename`) over `ai-title` over `last-prompt`.
   * Claude writes `custom-title` immediately before `ai-title`, so a reverse
   * scan that returns its first hit would always lose the manual rename.
   *
   * The watcher syncs a live transcript every few seconds until it has a
   * title, so only a row that names a title type is parsed: parsing every row
   * cost about 120 ms of CPU per sync on a 20 MB transcript.
   *
   * Returns undefined on a missing or unreadable file so sync can continue.
   */
  private async extractSessionTitle(
    filePath: string,
    sessionId: string
  ): Promise<string | undefined> {
    const found = new Map<string, string>();

    try {
      for await (const line of readFileLines(filePath)) {
        if (!TITLE_SOURCES.some((source) => line.includes(source.marker))) {
          continue;
        }

        let data: Record<string, unknown>;
        try {
          data = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        const source = TITLE_SOURCES.find(({ type }) => type === data.type);
        const title = source && data.sessionId === sessionId ? data[source.field] : undefined;
        if (source && typeof title === 'string' && title.trim()) {
          found.set(source.type, title);
        }
      }
    } catch {
      // Ignore missing/unreadable files so sync can continue.
      return undefined;
    }

    return TITLE_SOURCES.map(({ type }) => found.get(type)).find(Boolean);
  }
}
