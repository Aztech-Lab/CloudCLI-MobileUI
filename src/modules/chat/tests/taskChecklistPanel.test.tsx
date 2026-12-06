import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import '@/modules/i18n';
import { TaskChecklistPanel } from '@/modules/chat/transcript/TaskChecklistPanel';
import type { TaskChecklistView } from '@/modules/chat/utils/taskChecklist';

const VIEW: TaskChecklistView = {
  entries: [
    { id: '1', content: 'Read the hooks', status: 'completed' },
    { id: '2', content: 'Write the design', status: 'in_progress', activeForm: 'Writing the design' },
    { id: '3', content: 'Test every failure', status: 'pending' },
  ],
  done: 1,
  total: 3,
  current: { id: '2', content: 'Write the design', status: 'in_progress', activeForm: 'Writing the design' },
};

it('starts as a capsule, the count and the step in progress; a tap shows every step, another folds it', () => {
  const { container } = render(<TaskChecklistPanel view={VIEW} />);
  const header = screen.getByRole('button', { name: 'Task list: 1 of 3 done' });
  expect(header.textContent).toContain('1/3');
  expect(header.textContent).toContain('Writing the design');
  expect(header.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelectorAll('[data-slot="task-checklist-item"]')).toHaveLength(0);

  fireEvent.click(header);
  const items = [...container.querySelectorAll('[data-slot="task-checklist-item"]')];
  expect(items.map((item) => [item.textContent?.replace(/(done|in progress|to do)$/, ''), item.getAttribute('data-status')])).toEqual([
    ['Read the hooks', 'completed'],
    ['Write the design', 'in_progress'],
    ['Test every failure', 'pending'],
  ]);
  fireEvent.click(header);
  expect(container.querySelectorAll('[data-slot="task-checklist-item"]')).toHaveLength(0);
});

it('says so when every step is done', () => {
  render(<TaskChecklistPanel view={{ ...VIEW, done: 3, current: null }} />);
  expect(screen.getByRole('button').textContent).toContain('All done');
});
