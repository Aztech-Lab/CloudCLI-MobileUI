import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import '@/modules/i18n';
import TaskChecklistPanel from '@/modules/chat/composer/TaskChecklistPanel';
import type { TaskChecklistView } from '@/modules/chat/utils/taskChecklist';
import type { ChecklistEntry } from '@shared/checklist';
import type { SessionActivity } from '@/shared/types';

/**
 * The task checklist above the composer: while a turn works, done steps fold into a count, the
 * current one and the next two show; a step just ticked off stays a moment; while only background
 * work runs an unfinished list stays open; with nothing running an unfinished list is one folded
 * line, and a finished one leaves.
 */

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const STEPS = ['Read the hooks', 'Write the design', 'Build the panel', 'Test it', 'Ship it'];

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
const background: SessionActivity = { statusText: '', canInterrupt: false, startedAt: Date.now(), background: true, tasks: [] };
const FINISHED = view(['completed', 'completed', 'completed', 'completed', 'completed']);

const panel = (container: HTMLElement) => container.querySelector('[data-slot="task-checklist"]');
const header = (container: HTMLElement) => container.querySelector('[data-slot="task-checklist-header"]') as HTMLButtonElement;
const shown = (container: HTMLElement) => [...container.querySelectorAll('[data-slot="task-checklist-step"][data-visible="true"]')]
  .map((step) => [step.querySelector('[data-slot="task-checklist-step-text"]')?.textContent, step.getAttribute('data-status')]);

it('during a turn: open, the step in progress names the header, done steps are counted, the next two wait', () => {
  const { container } = render(<TaskChecklistPanel activity={turn} checklist={view(['completed', 'in_progress', 'pending', 'pending', 'pending'])} underActivityTab />);
  expect(header(container).textContent).toContain('Checklist 1/5');
  expect(header(container).textContent).toContain('Doing: Write the design');
  expect(header(container).getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: /1 done/ }).getAttribute('aria-expanded')).toBe('false');
  expect(shown(container)).toEqual([
    ['Write the design', 'current'],
    ['Build the panel', 'pending'],
    ['Test it', 'pending'],
  ]);
  expect(container.querySelector('[data-slot="task-checklist-more"]')?.textContent).toBe('+1');

  fireEvent.click(screen.getByRole('button', { name: /1 done/ }));
  expect(shown(container)[0]).toEqual(['Read the hooks', 'completed']);
});

it('a step ticked off stays in view a moment, then folds into the count', () => {
  const { container, rerender } = render(<TaskChecklistPanel activity={turn} checklist={view(['completed', 'in_progress', 'pending', 'pending', 'pending'])} underActivityTab />);
  rerender(<TaskChecklistPanel activity={turn} checklist={view(['completed', 'completed', 'in_progress', 'pending', 'pending'])} underActivityTab />);
  expect(shown(container)[0]).toEqual(['Write the design', 'completed']);
  expect(container.querySelector('[data-fresh]')?.textContent).toContain('Write the design');

  act(() => { vi.advanceTimersByTime(1000); });
  expect(shown(container).map(([text]) => text)).toEqual(['Build the panel', 'Test it', 'Ship it']);
  expect(container.textContent).toContain('2 done');
});

it('with nothing running, an unfinished list is one folded line that a tap opens and folds again', () => {
  const { container } = render(<TaskChecklistPanel activity={null} checklist={view(['completed', 'completed', 'pending', 'pending', 'pending'])} underActivityTab={false} />);
  expect(header(container).textContent).toContain('Checklist 2/5');
  expect(header(container).textContent).toContain('Next: Build the panel');
  expect(header(container).getAttribute('aria-expanded')).toBe('false');
  expect(panel(container)?.hasAttribute('data-under-tab')).toBe(false);
  // Nothing runs: the next step is only next, not spinning.
  expect(container.querySelector('[data-status="current"]')).toBeNull();

  fireEvent.click(header(container));
  expect(header(container).getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(header(container));
  expect(header(container).getAttribute('aria-expanded')).toBe('false');
});

it('a fold holds for the mode it was made in: a turn that starts opens the list again', () => {
  const steps = view(['completed', 'completed', 'in_progress', 'pending', 'pending']);
  const { container, rerender } = render(<TaskChecklistPanel activity={null} checklist={steps} underActivityTab={false} />);
  fireEvent.click(header(container));
  fireEvent.click(header(container));
  expect(header(container).getAttribute('aria-expanded')).toBe('false');

  rerender(<TaskChecklistPanel activity={turn} checklist={steps} underActivityTab />);
  expect(header(container).getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(header(container));
  expect(header(container).getAttribute('aria-expanded')).toBe('false');
  // The turn ends with its agents still working: the same live list, still folded as asked.
  rerender(<TaskChecklistPanel activity={background} checklist={steps} underActivityTab />);
  expect(header(container).getAttribute('aria-expanded')).toBe('false');
});

it('while background work runs, a list with steps left stays open under it', () => {
  const { container } = render(<TaskChecklistPanel activity={background} checklist={view(['completed', 'in_progress', 'pending', 'pending', 'pending'])} underActivityTab />);
  expect(panel(container)?.getAttribute('data-mode')).toBe('live');
  expect(header(container).getAttribute('aria-expanded')).toBe('true');
  expect(shown(container)).toEqual([
    ['Write the design', 'current'],
    ['Build the panel', 'pending'],
    ['Test it', 'pending'],
  ]);
});

it('background work does not keep a finished list up', () => {
  const { container } = render(<TaskChecklistPanel activity={background} checklist={FINISHED} underActivityTab />);
  expect(panel(container)).toBeNull();
});

it('a finished list stays while its turn runs and leaves once the turn ends', () => {
  const { container, rerender } = render(<TaskChecklistPanel activity={turn} checklist={FINISHED} underActivityTab />);
  expect(header(container).textContent).toContain('Checklist 5/5');
  rerender(<TaskChecklistPanel activity={null} checklist={FINISHED} underActivityTab={false} />);
  expect(panel(container)?.className).toContain('chat-activity-exit');
  act(() => { vi.advanceTimersByTime(300); });
  expect(panel(container)).toBeNull();
});

it('nothing shows without a list', () => {
  const { container } = render(<TaskChecklistPanel activity={turn} checklist={null} underActivityTab />);
  expect(panel(container)).toBeNull();
});
