import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import '@/modules/i18n';
import RunTray from '@/modules/chat/composer/RunTray';
import type { TaskChecklistView } from '@/modules/chat/utils/taskChecklist';
import type { ChecklistEntry } from '@shared/checklist';
import type { SessionActivity } from '@/shared/types';

/**
 * The run tray's checklist (docs/fork/LAYOUT.md, "Dock"): while a turn works, done steps fold into
 * a count, the current one and the next two show; a step just ticked off stays a moment; with no
 * turn running, an unfinished list is one folded line, and a finished one leaves.
 */

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const STEPS = ['Read the hooks', 'Write the design', 'Build the tray', 'Test it', 'Ship it'];

const view = (statuses: ChecklistEntry['status'][]): TaskChecklistView => {
  const entries = STEPS.map((content, index) => ({ id: String(index + 1), content, status: statuses[index], activeForm: `Doing: ${content}` }));
  return {
    entries,
    done: entries.filter((entry) => entry.status === 'completed').length,
    total: entries.length,
    current: entries.find((entry) => entry.status === 'in_progress') ?? entries.find((entry) => entry.status === 'pending') ?? null,
  };
};

const turn: SessionActivity = { statusText: 'Working', canInterrupt: true, startedAt: Date.now() };

const shown = (container: HTMLElement) => [...container.querySelectorAll('[data-slot="run-tray-step"][data-visible="true"]')]
  .map((step) => [step.querySelector('[data-slot="run-tray-step-text"]')?.textContent, step.getAttribute('data-status')]);

it('during a turn: the step in progress names the tray, done steps are counted, the next two wait', () => {
  const { container } = render(<RunTray activity={turn} checklist={view(['completed', 'in_progress', 'pending', 'pending', 'pending'])} />);
  expect(container.textContent).toContain('Doing: Write the design');
  expect(screen.getByRole('button', { name: /1 done/ }).getAttribute('aria-expanded')).toBe('false');
  expect(shown(container)).toEqual([
    ['Write the design', 'current'],
    ['Build the tray', 'pending'],
    ['Test it', 'pending'],
  ]);
  expect(container.querySelector('[data-slot="run-tray-more"]')?.textContent).toBe('+1');

  fireEvent.click(screen.getByRole('button', { name: /1 done/ }));
  expect(shown(container)[0]).toEqual(['Read the hooks', 'completed']);
});

it('a step ticked off stays in view a moment, then folds into the count', () => {
  const { container, rerender } = render(<RunTray activity={turn} checklist={view(['completed', 'in_progress', 'pending', 'pending', 'pending'])} />);
  rerender(<RunTray activity={turn} checklist={view(['completed', 'completed', 'in_progress', 'pending', 'pending'])} />);
  expect(shown(container)[0]).toEqual(['Write the design', 'completed']);
  expect(container.querySelector('[data-fresh]')?.textContent).toContain('Write the design');

  act(() => { vi.advanceTimersByTime(1000); });
  expect(shown(container).map(([text]) => text)).toEqual(['Build the tray', 'Test it', 'Ship it']);
  expect(container.textContent).toContain('2 done');
});

it('with no turn running, an unfinished list is one folded line that a tap opens', () => {
  const { container } = render(<RunTray activity={null} checklist={view(['completed', 'completed', 'pending', 'pending', 'pending'])} />);
  const header = container.querySelector('[data-slot="run-tray-header"]') as HTMLButtonElement;
  expect(header.textContent).toContain('Checklist 2/5');
  expect(header.textContent).toContain('Next: Build the tray');
  expect(header.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();

  fireEvent.click(header);
  expect(header.getAttribute('aria-expanded')).toBe('true');
});

it('while background work runs, a list with steps left stays open under it', () => {
  const background: SessionActivity = { statusText: '', canInterrupt: false, startedAt: Date.now(), background: true, tasks: [] };
  const { container } = render(<RunTray activity={background} checklist={view(['completed', 'in_progress', 'pending', 'pending', 'pending'])} />);
  expect(container.querySelector('[data-slot="run-tray"]')?.getAttribute('data-mode')).toBe('background');
  expect(container.querySelector('[data-slot="run-tray-header"]')?.getAttribute('aria-expanded')).toBe('true');
  expect(shown(container)).toEqual([
    ['Write the design', 'current'],
    ['Build the tray', 'pending'],
    ['Test it', 'pending'],
  ]);
});

it('background work does not keep a finished list up', () => {
  const background: SessionActivity = { statusText: '', canInterrupt: false, startedAt: Date.now(), background: true, tasks: [] };
  const { container } = render(<RunTray activity={background} checklist={view(['completed', 'completed', 'completed', 'completed', 'completed'])} />);
  expect(container.querySelector('[data-slot="run-tray"]')?.getAttribute('data-mode')).toBe('background');
  expect(container.querySelector('[data-slot="run-tray-body"]')).toBeNull();
});

it('a finished list leaves once the turn ends', () => {
  const { container, rerender } = render(<RunTray activity={turn} checklist={view(['completed', 'completed', 'completed', 'completed', 'completed'])} />);
  expect(container.querySelector('[data-slot="run-tray"]')).not.toBeNull();
  rerender(<RunTray activity={null} checklist={view(['completed', 'completed', 'completed', 'completed', 'completed'])} />);
  act(() => { vi.advanceTimersByTime(300); });
  expect(container.querySelector('[data-slot="run-tray"]')).toBeNull();
});
