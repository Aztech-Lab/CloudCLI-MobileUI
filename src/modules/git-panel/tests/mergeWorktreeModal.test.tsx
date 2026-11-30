import assert from 'node:assert/strict';

import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import MergeWorktreeModal from '@/modules/git-panel/modals/MergeWorktreeModal';
import type { WorktreeInfo } from '@/shared/types';

/**
 * The commit message follows the default for the branch, the squash choice and the
 * locale until the user types one; a newly opened worktree starts over.
 */

const worktree = (branch: string): WorktreeInfo => ({
  path: `/repo/.worktrees/${branch}`,
  branch,
  headSha: 'abc123',
  isMain: false,
  isCurrent: false,
  isLocked: false,
  isDetached: false,
  changedFileCount: 0,
  ahead: 2,
  behind: 0,
  lastCommitSubject: null,
  lastCommitDate: null,
  linkedProjectId: null,
  linkedProjectArchived: false,
});

const renderModal = (target: WorktreeInfo | null) => {
  const onMerge = vi.fn(async () => true);
  const view = render(
    <MergeWorktreeModal worktree={target} baseBranch="main" isMerging={false} onClose={() => {}} onMerge={onMerge} />,
  );
  const rerender = (next: WorktreeInfo | null) => view.rerender(
    <MergeWorktreeModal worktree={next} baseBranch="main" isMerging={false} onClose={() => {}} onMerge={onMerge} />,
  );
  return { rerender, onMerge };
};

const messageBox = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const squashBox = () => screen.getByRole('checkbox', { name: /Squash commits/ }) as HTMLInputElement;

test('an untouched message follows the squash choice', () => {
  renderModal(worktree('feature'));

  assert.equal(messageBox().value, "Squash merge branch 'feature'");
  fireEvent.click(squashBox());
  assert.equal(messageBox().value, "Merge branch 'feature'");
  fireEvent.click(squashBox());
  assert.equal(messageBox().value, "Squash merge branch 'feature'");
});

test('a typed message survives the squash toggle and is what the merge sends', async () => {
  const { onMerge } = renderModal(worktree('feature'));

  fireEvent.change(messageBox(), { target: { value: 'Ship the feature' } });
  fireEvent.click(squashBox());
  assert.equal(messageBox().value, 'Ship the feature');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
  });
  assert.deepEqual(onMerge.mock.calls[0], [
    '/repo/.worktrees/feature',
    { squash: false, message: 'Ship the feature', removeAfterMerge: true },
  ]);
});

test('another worktree resets every field; reopening the same one keeps them', () => {
  const first = worktree('feature');
  const { rerender } = renderModal(first);

  fireEvent.change(messageBox(), { target: { value: 'Typed' } });
  fireEvent.click(squashBox());

  rerender(null);
  rerender(first);
  assert.equal(messageBox().value, 'Typed', 'the same worktree reopens as it was left');
  assert.equal(squashBox().checked, false);

  rerender(worktree('other'));
  assert.equal(messageBox().value, "Squash merge branch 'other'");
  assert.equal(squashBox().checked, true);
});

test('an untouched message follows the language', async () => {
  renderModal(worktree('feature'));
  try {
    await act(async () => {
      await i18n.changeLanguage('zh-CN');
    });
    assert.equal(messageBox().value, "压缩合并分支 'feature'");
  } finally {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  }
});
