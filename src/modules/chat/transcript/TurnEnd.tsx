import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { LLMProvider, Project } from '@/shared/types';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { useDisclosure } from '@/modules/chat/context/TranscriptSessionContext';
import { DiffStatsBadge } from '@/modules/chat/tools/DiffStatsBadge';
import { TranscriptCard } from '@/modules/chat/tools/TranscriptCard';
import MessageCopyControl from '@/modules/chat/transcript/MessageCopyControl';
import MessageModelLabel from '@/modules/chat/transcript/MessageModelLabel';
import MessageSpeakControl from '@/modules/chat/transcript/MessageSpeakControl';
import { stripProposedPlanEnvelope } from '@/modules/chat/utils/chatFormatting';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';
import type { FileChange, TurnEndItem } from '@/modules/chat/utils/transcriptTurns';

type TurnEndProps = {
  item: TurnEndItem;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  selectedProject?: Project | null;
  provider: LLMProvider | string;
};

/** How many files the card lists before "Show all": a long refactor's card stays one screen. */
const FILES_SHOWN = 8;

/** A file's mark in the card: M for a change to it, A for a file the turn wrote new. */
const FILE_MARKS: Record<FileChange['kind'], { mark: string; labelKey: string }> = {
  edit: { mark: 'M', labelKey: 'turnEnd.edited' },
  new: { mark: 'A', labelKey: 'turnEnd.created' },
};

type ShownPath = { folder: string; name: string };

/** The folder part of a path, with its trailing slash: `/a/b/` for `/a/b/c.ts`. */
const folderOf = (filePath: string): string => filePath.slice(0, filePath.lastIndexOf('/') + 1);

/** The longest folder every path lies in: `/a/` for `/a/b/x` and `/a/c/y`. */
const commonFolder = (paths: string[]): string =>
  paths.map(folderOf).reduce((common, folder) => {
    const shared = [...common].findIndex((char, i) => char !== folder[i]);
    return folderOf(shared === -1 ? common : common.slice(0, shared));
  });

/**
 * The paths as the card shows them, never absolute: a file in the project relative to the project,
 * a file outside it (another worktree, `~/.claude`) relative to the folder the turn's outside files
 * share, so a turn in a sibling checkout reads `src/…`, not `/home/…/checkout/src/…`. Each is split
 * into folder and name; the row's title keeps the full path.
 */
function shownPaths(paths: string[], root: string | undefined): Map<string, ShownPath> {
  const inside = (filePath: string) => Boolean(root) && filePath.startsWith(`${root}/`);
  const outside = paths.filter((filePath) => !inside(filePath));
  const outsideBase = outside.length > 0 ? commonFolder(outside) : '';
  return new Map(paths.map((filePath) => {
    const relative = filePath.slice(inside(filePath) ? `${root}/`.length : outsideBase.length);
    const cut = relative.lastIndexOf('/') + 1;
    return [filePath, { folder: relative.slice(0, cut), name: relative.slice(cut) }];
  }));
}

type TurnFilesProps = {
  files: FileChange[];
  totals: TurnEndItem['totals'];
  disclosureKey: string;
  root: string | undefined;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
};

/** "Changed N files +a −r", then one row per file; a tap on a row opens the file's diff. */
function TurnFiles({ files, totals, disclosureKey, root, onFileOpen }: TurnFilesProps) {
  const { t } = useTranslation('chat');
  const isExporting = useIsExportingTranscript();
  // One way, like a long code block: folding back would pull the transcript up under the reader.
  const [showsAll, setShowsAll] = useDisclosure(disclosureKey);
  const shown = showsAll || isExporting ? files : files.slice(0, FILES_SHOWN);
  // Over every file, not the shown ones: "Show all" must not move the paths already on screen.
  const paths = useMemo(() => shownPaths(files.map((file) => file.path), root), [files, root]);

  return (
    <div data-slot="turn-files" className="mt-2">
      <TranscriptCard>
        <div data-slot="turn-files-header" className="flex items-center gap-2 px-3 py-2 text-[13px] font-medium text-foreground">
          <span>{t('turnEnd.changed', { count: files.length })}</span>
          <DiffStatsBadge stats={totals} />
        </div>
        <ul data-slot="turn-files-list" className="pb-1">
          {shown.map((file) => {
            const { folder, name } = paths.get(file.path)!;
            const { mark, labelKey } = FILE_MARKS[file.kind];
            return (
              <li key={file.path}>
                <button
                  type="button"
                  data-slot="turn-file"
                  data-kind={file.kind}
                  title={file.path}
                  onClick={() => onFileOpen?.(file.path, file.diff)}
                  className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-muted/60"
                >
                  <span data-slot="turn-file-mark" aria-hidden className="w-3 flex-shrink-0 text-center font-mono text-[11px] font-semibold text-muted-foreground">
                    {mark}
                  </span>
                  <span className="sr-only">{t(labelKey)}</span>
                  <span data-slot="turn-file-path" className="flex min-w-0 flex-1 font-mono">
                    <span data-slot="turn-file-folder" className="min-w-0 truncate text-muted-foreground">{folder}</span>
                    <span data-slot="turn-file-name" className="flex-shrink-0 text-foreground">{name}</span>
                  </span>
                  <DiffStatsBadge stats={file} className="flex-shrink-0" />
                </button>
              </li>
            );
          })}
        </ul>
        {shown.length < files.length && (
          <button
            type="button"
            data-slot="turn-files-more"
            onClick={() => setShowsAll(true)}
            className="w-full px-3 pb-2 pt-1 text-left text-xs text-muted-foreground hover:text-foreground"
          >
            {t('turnEnd.showAll', { count: files.length })}
          </button>
        )}
      </TranscriptCard>
    </div>
  );
}

/**
 * The end of a finished turn (docs/fork/LAYOUT.md, "Turn end"): one muted line with the time
 * the turn ended, the model that answered and the turn's prose to copy or hear, once per turn
 * instead of under every reply; then, when the turn changed files, the files card.
 */
function TurnEnd({ item, onFileOpen, selectedProject, provider }: TurnEndProps) {
  const isExporting = useIsExportingTranscript();
  const time = useMemo(
    () => new Date(item.timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
    [item.timestamp],
  );
  const prose = useMemo(
    () => item.prose.map((text) => (provider === 'codex' ? stripProposedPlanEnvelope(text) : text)).join('\n\n'),
    [item.prose, provider],
  );
  const key = getIntrinsicMessageKey(item.after) ?? String(item.timestamp);

  return (
    <div className="chat-message turn-end px-3 sm:px-0" data-slot="turn-end">
      <div data-slot="turn-meta" className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        <time data-slot="turn-time">{time}</time>
        {item.model && (
          <>
            <span data-slot="turn-meta-dot" aria-hidden>·</span>
            <MessageModelLabel model={item.model} />
          </>
        )}
        {!isExporting && prose && (
          <>
            <span data-slot="turn-meta-dot" aria-hidden>·</span>
            <div data-slot="turn-actions" className="flex items-center">
              <MessageCopyControl content={prose} messageType="assistant" />
              <MessageSpeakControl content={prose} />
            </div>
          </>
        )}
      </div>
      {item.files.length > 0 && (
        <TurnFiles
          files={item.files}
          totals={item.totals}
          disclosureKey={`files:${key}`}
          root={selectedProject?.fullPath}
          onFileOpen={onFileOpen}
        />
      )}
    </div>
  );
}

/** Memoized: a finished turn's end is the same object on every tick (transcriptTurns). */
export default memo(TurnEnd);
