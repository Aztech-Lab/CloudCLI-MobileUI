import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import type { Project } from '@/shared/types';

/**
 * A desktop sidebar row's actions (rename/delete on a project, pin and options
 * on a session) are always shown on touch screens, and a session's always. The
 * row's text must end before them instead of running underneath.
 */

vi.mock('@/modules/sidebar/hooks/useCompactSidebar', () => ({ useCompactSidebar: () => false }));
vi.mock('@/modules/sidebar/SidebarProjectSessions', () => ({ default: () => null }));
const { default: SidebarProjectItem } = await import('@/modules/sidebar/SidebarProjectItem');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const nightCss = fs.readFileSync(path.join(REPO_ROOT, 'src', 'themes', 'bp-night', 'bp-night.css'), 'utf8');

const noop = () => {};
const CALLBACKS = [
  'onRenameDraftChange', 'onToggleProject', 'onProjectSelect', 'onToggleStarProject', 'onStartEditingProject',
  'onCancelEditingProject', 'onSaveProjectName', 'onDeleteProject', 'onSessionSelect', 'onArchiveSession',
  'onDeleteSession', 'onLoadMoreSessions', 'onNewSession', 'onStartEditingSession', 'onCancelEditingSession',
  'onSaveEditingSession', 'onSetSessionSelection', 'onToggleSessionSelected', 'onCancelSessionSelection',
  'onDeleteSelectedSessions',
];

test('the project path line truncates before the row actions', () => {
  const fullPath = '/home/someone/work/clients/acme/projects/demo-app';
  const project = { projectId: 'p1', name: 'demo-app', displayName: 'demo-app', fullPath, sessions: [] } as unknown as Project;
  const props = {
    ...Object.fromEntries(CALLBACKS.map((name) => [name, noop])),
    project, selectedProject: null, selectedSession: null, isExpanded: false, isDeleting: false,
    isStarred: false, isEditing: false, renameDraft: '', sessions: [], initialSessionsLoaded: true,
    isLoadingMoreSessions: false, currentTime: new Date('2026-11-27T12:00:00Z'), sessionRenameId: null,
    sessionRenameDraft: '', tasksEnabled: false, mcpServerStatus: null, activeSessions: new Set(),
    backgroundSessionIds: new Set(), attentionSessionIds: new Set(), selectedSessionIds: null,
    t: (key: string) => key,
  };

  const { getByTitle } = render(React.createElement(SidebarProjectItem, props as unknown as React.ComponentProps<typeof SidebarProjectItem>));
  const pathLine = getByTitle(fullPath).parentElement;

  assert.ok(pathLine?.classList.contains('truncate'), `path line classes: ${pathLine?.className}`);
});

test('BP Night leaves the desktop session row its reserved right padding', () => {
  // Rules that style the desktop session anchor (`a.rounded-md.border.p-2`, see SidebarSessionItem).
  // Its pin and options sit on top of it, in the right padding the component sets (pr-11 or
  // pr-[4.5rem]); a skin that overrides that padding puts them over the title and age.
  const rules = nightCss
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map((chunk) => chunk.split('{'))
    .filter((parts) => parts.length >= 2 && parts.at(-2)?.includes('a[class*="rounded-md border p-2"]'))
    .map((parts) => parts.at(-1) ?? '');

  assert.ok(rules.length > 0, 'bp-night.css no longer styles the desktop session row; update this test');
  for (const declarations of rules) {
    assert.doesNotMatch(declarations, /(^|[;\s])padding(-right|-inline(-end)?)?\s*:/, declarations.trim());
  }
});
