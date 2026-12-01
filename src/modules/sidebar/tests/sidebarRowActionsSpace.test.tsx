import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import type { Project } from '@/shared/types';

/**
 * A desktop sidebar row's actions (rename/delete on a project, pin and options on a
 * session) sit beside its text, which must end before them instead of running
 * underneath. On touch, where nothing hovers, a project's rename/delete show on the
 * selected row only, and an unpinned session's pin only on the selected row.
 */

vi.mock('@/modules/sidebar/hooks/useCompactSidebar', () => ({ useCompactSidebar: () => false }));
vi.mock('@/modules/sidebar/SidebarProjectSessions', () => ({ default: () => null }));
const { default: SidebarProjectItem } = await import('@/modules/sidebar/SidebarProjectItem');
const { pinRowPadding } = await import('@/modules/sidebar/utils/sessionRowPadding');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
// BP Night's structure lives in the night family's stylesheet (docs/fork/THEMING.md, "Theme families").
const nightCss = fs.readFileSync(path.join(REPO_ROOT, 'src', 'themes', 'families', 'night', 'night.css'), 'utf8');

const noop = () => {};
const CALLBACKS = [
  'onRenameDraftChange', 'onToggleProject', 'onProjectSelect', 'onToggleStarProject', 'onStartEditingProject',
  'onCancelEditingProject', 'onSaveProjectName', 'onDeleteProject', 'onSessionSelect', 'onArchiveSession',
  'onDeleteSession', 'onLoadMoreSessions', 'onNewSession', 'onStartEditingSession', 'onCancelEditingSession',
  'onSaveEditingSession', 'onSetSessionSelection', 'onToggleSessionSelected', 'onCancelSessionSelection',
  'onDeleteSelectedSessions',
];

const FULL_PATH = '/home/someone/work/clients/acme/projects/demo-app';
const PROJECT = { projectId: 'p1', name: 'demo-app', displayName: 'demo-app', fullPath: FULL_PATH, sessions: [] } as unknown as Project;
const renderProjectRow = (selectedProject: Project | null) => {
  const project = PROJECT;
  const props = {
    ...Object.fromEntries(CALLBACKS.map((name) => [name, noop])),
    project, selectedProject, selectedSession: null, isExpanded: false, isDeleting: false,
    isStarred: false, isEditing: false, renameDraft: '', sessions: [], initialSessionsLoaded: true,
    isLoadingMoreSessions: false, currentTime: new Date('2026-11-27T12:00:00Z'), sessionRenameId: null,
    sessionRenameDraft: '', tasksEnabled: false, mcpServerStatus: null, activeSessions: new Set(),
    backgroundSessionIds: new Set(), attentionSessionIds: new Set(), selectedSessionIds: null,
    t: (key: string) => key,
  };
  return render(React.createElement(SidebarProjectItem, props as unknown as React.ComponentProps<typeof SidebarProjectItem>));
};

test('the project path line truncates before the row actions', () => {
  const { getByTitle } = renderProjectRow(null);
  const pathLine = getByTitle(FULL_PATH).parentElement;

  assert.ok(pathLine?.classList.contains('truncate'), `path line classes: ${pathLine?.className}`);
});

test('on touch, rename and delete show on the selected project only; other rows give their width back', () => {
  const other = renderProjectRow(null);
  for (const title of ['tooltips.renameProject', 'tooltips.deleteProject']) {
    const action = other.getByTitle(title);
    assert.ok(action.classList.contains('touch:hidden'), action.className);
    assert.ok(!action.classList.contains('touch:opacity-100'), action.className);
  }
  other.unmount();

  const selected = renderProjectRow(PROJECT);
  for (const title of ['tooltips.renameProject', 'tooltips.deleteProject']) {
    const action = selected.getByTitle(title);
    assert.ok(action.classList.contains('touch:opacity-100'), action.className);
    assert.ok(!action.classList.contains('touch:hidden'), action.className);
  }
});

test('a session row reserves its pin\'s width on touch only when the pin shows', () => {
  assert.equal(pinRowPadding(false, true), 'pr-11');
  assert.equal(pinRowPadding(true, false), 'pr-[4.5rem]');
  assert.equal(pinRowPadding(true, true), 'pr-[4.5rem] touch:pr-11');
});

test('BP Night leaves the desktop session row its geometry: padding, border, margin', () => {
  // Rules that style the desktop session anchor (`a.rounded-md.border.p-2`, see SidebarSessionItem).
  // Its pin and options sit on top of it, in the right padding the component sets (pr-11 or
  // pr-[4.5rem]); a skin that overrides that padding puts them over the title and age. The
  // selector matches only the selected row, so any geometry here would also make the selected
  // row a different size from the others: it may only take colours.
  const rules = nightCss
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map((chunk) => chunk.split('{'))
    .filter((parts) => parts.length >= 2 && parts.at(-2)?.includes('a[class*="rounded-md border p-2"]'))
    .map((parts) => parts.at(-1) ?? '');

  assert.ok(rules.length > 0, 'night.css no longer styles the desktop session row; update this test');
  for (const declarations of rules) {
    assert.doesNotMatch(declarations, /(^|[;\s])(padding|margin|border(?!-color)(?!-radius))[\w-]*\s*:/, declarations.trim());
  }
});
