import assert from 'node:assert/strict';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import '@/modules/i18n';
import ChangesView from '@/modules/git-panel/changes/ChangesView';
import type { GitStatusResponse } from '@/shared/types';

/**
 * The Staged section mirrors the git index from /status. A click flips it at once,
 * and that optimistic state holds while the stage calls are in flight, even when a
 * status refresh lands meanwhile; once they settle, the index takes over again.
 */

const status = (staged: string[]): GitStatusResponse => ({
  branch: 'main',
  hasCommits: true,
  modified: ['a.ts', 'b.ts'],
  staged,
});

const deferred = () => {
  let resolve: (value: boolean) => void = () => {};
  const promise = new Promise<boolean>((done) => { resolve = done; });
  return { promise, resolve };
};

const renderChanges = (gitStatus: GitStatusResponse, onStageFiles: (files: string[]) => Promise<boolean>) => {
  const props = {
    isMobile: false,
    projectPath: '/repo',
    gitDiff: {},
    isLoading: false,
    wrapText: false,
    isCreatingInitialCommit: false,
    onWrapTextChange: () => {},
    onCreateInitialCommit: async () => true,
    onOpenFile: async () => {},
    onDiscardFile: async () => {},
    onDeleteFile: async () => {},
    onStageFiles,
    onUnstageFiles: async () => true,
    onCommitChanges: async () => true,
    onRequestConfirmation: () => {},
    onExpandedFilesChange: () => {},
  };
  const view = render(<ChangesView {...props} gitStatus={gitStatus} />);
  return { rerender: (next: GitStatusResponse) => view.rerender(<ChangesView {...props} gitStatus={next} />) };
};

const stagedHeading = () => screen.getByText(/^Staged \(\d+\)$/).textContent;

test('a click stages at once, holds through a stale refresh, and the index takes over once the call settles', async () => {
  const stageCall = deferred();
  const onStageFiles = vi.fn(() => stageCall.promise);
  const { rerender } = renderChanges(status(['a.ts']), onStageFiles);
  assert.equal(stagedHeading(), 'Staged (1)');

  const unstaged = screen.getAllByRole('checkbox').find((box) => !(box as HTMLInputElement).checked);
  assert.ok(unstaged);
  fireEvent.click(unstaged);
  assert.equal(stagedHeading(), 'Staged (2)', 'optimistic');

  rerender(status(['a.ts']));
  assert.equal(stagedHeading(), 'Staged (2)', 'a refresh from before the click does not undo it');

  await act(async () => {
    stageCall.resolve(true);
    await stageCall.promise;
  });
  rerender(status(['a.ts', 'b.ts']));
  assert.equal(stagedHeading(), 'Staged (2)');

  rerender(status([]));
  await waitFor(() => assert.equal(stagedHeading(), 'Staged (0)', 'with nothing in flight, the index is the truth'));
});
