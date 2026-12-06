import { ArrowRight, GitMerge, RefreshCw } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { MergeWorktreeOptions, WorktreeInfo } from '@/shared/types';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

type MergeWorktreeModalProps = {
  /** Worktree being merged; null keeps the modal closed. */
  worktree: WorktreeInfo | null;
  /** Merge target — the branch checked out in the main worktree. */
  baseBranch: string | null;
  isMerging: boolean;
  onClose: () => void;
  onMerge: (worktreePath: string, options: MergeWorktreeOptions) => Promise<boolean>;
};

/** Rendered by WorktreesView to confirm merging a worktree branch into the base branch. */
export default function MergeWorktreeModal({
  worktree,
  baseBranch,
  isMerging,
  onClose,
  onMerge,
}: MergeWorktreeModalProps) {
  const { t } = useTranslation();
  const [squash, setSquash] = useState(true);
  /** The message as the user typed it; null while untouched, so it follows the default. */
  const [editedMessage, setEditedMessage] = useState<string | null>(null);
  const [removeAfterMerge, setRemoveAfterMerge] = useState(true);
  // Default commit message for the current branch/squash combination.
  const defaultMessage = useCallback((branch: string | null, nextSquash: boolean): string => {
    if (!branch) {
      return '';
    }
    return nextSquash
      ? t('git:merge.defaultSquash', { branch })
      : t('git:merge.defaultMerge', { branch });
  }, [t]);

  // An untouched message is the default for the current branch, squash choice and
  // locale, so toggling squash or switching language rewrites it and the submitted
  // merge uses the active language.
  const message = editedMessage ?? defaultMessage(worktree?.branch ?? null, squash);

  // A newly opened worktree resets every field, including the commit message,
  // adjusted during render. Reopening the same worktree keeps them.
  const [formWorktree, setFormWorktree] = useState<WorktreeInfo | null>(null);
  if (worktree && worktree !== formWorktree) {
    setFormWorktree(worktree);
    setSquash(true);
    setRemoveAfterMerge(true);
    setEditedMessage(null);
  }

  const handleMerge = async () => {
    if (!worktree) {
      return;
    }

    const success = await onMerge(worktree.path, {
      squash,
      message: message.trim(),
      removeAfterMerge,
    });
    if (success) {
      onClose();
    }
  };

  if (!worktree) {
    return null;
  }

  const commitLabel = t('git:merge.commitsCount', { count: worktree.ahead });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div
        className="relative w-full max-w-md overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
        role="dialog"
        data-slot="dialog-content"
        aria-modal="true"
        aria-labelledby="merge-worktree-title"
      >
        <ContinuousCorners />
        <div className="p-6">
          <h3 id="merge-worktree-title" className="mb-1 text-lg font-semibold text-foreground">
            {t('git:merge.title')}
          </h3>

          {/* branch → base branch summary */}
          <div className="mb-4 flex items-center gap-2 text-sm">
            <span className="max-w-[45%] truncate rounded-md bg-primary/10 px-2 py-1 font-mono text-primary">
              {worktree.branch}
            </span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-[45%] truncate rounded-md bg-muted px-2 py-1 font-mono text-foreground/80">
              {baseBranch}
            </span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{commitLabel}</span>
          </div>

          <label className="mb-3 flex cursor-pointer items-start gap-2 text-sm text-foreground/80">
            <input
              type="checkbox"
              checked={squash}
              onChange={(event) => setSquash(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border accent-primary"
            />
            <span>
              {t('git:merge.squashLabel')}
              <span className="block text-xs text-muted-foreground">
                {t('git:merge.squashDesc', { count: worktree.ahead, branch: baseBranch })}
              </span>
            </span>
          </label>

          <div className="mb-3">
            <label htmlFor="merge-worktree-message" className="mb-2 block text-sm font-medium text-foreground/80">
              {t('git:merge.messageLabel')}
            </label>
            <textarea
              id="merge-worktree-message"
              value={message}
              onChange={(event) => setEditedMessage(event.target.value)}
              rows={2}
              className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/30 focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>

          <label className="mb-4 flex cursor-pointer items-start gap-2 text-sm text-foreground/80">
            <input
              type="checkbox"
              checked={removeAfterMerge}
              onChange={(event) => setRemoveAfterMerge(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border accent-primary"
            />
            <span>
              {t('git:merge.cleanupLabel')}
              <span className="block text-xs text-muted-foreground">
                {t('git:merge.cleanupDesc')}
              </span>
            </span>
          </label>

          <div className="flex justify-end space-x-3">
            <button
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {t('git:confirm.cancel')}
            </button>
            <button
              onClick={() => void handleMerge()}
              disabled={isMerging || !message.trim()}
              className="flex items-center space-x-2 rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isMerging ? (
                <>
                  <RefreshCw className="h-3 w-3 animate-spin" />
                  <span>{t('git:merge.merging')}</span>
                </>
              ) : (
                <>
                  <GitMerge className="h-3 w-3" />
                  <span>{squash ? t('git:merge.squashAndMerge') : t('git:merge.merge')}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
