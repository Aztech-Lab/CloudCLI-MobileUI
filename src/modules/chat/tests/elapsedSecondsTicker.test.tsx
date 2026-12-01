import { act, render } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useElapsedSeconds } from '@/modules/chat/hooks/useElapsedSeconds';

/**
 * The activity tab and every running agent card count their seconds on one
 * shared timer, so the page renders once a second however many clocks run.
 */

function Clock({ id, startedAt }: { id: string; startedAt: number | null }) {
  return <span data-testid={id}>{useElapsedSeconds(startedAt)}</span>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

it('ticks every running clock in one render, on one timer', () => {
  const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
  const now = Date.now();
  let commits = 0;
  const { getByTestId } = render(
    <Profiler id="clocks" onRender={() => { commits += 1; }}>
      <Clock id="tab" startedAt={now - 10_000} />
      <Clock id="agent-1" startedAt={now - 3_000} />
      <Clock id="agent-2" startedAt={now - 65_000} />
    </Profiler>,
  );
  expect(setIntervalSpy).toHaveBeenCalledTimes(1);
  expect([getByTestId('tab'), getByTestId('agent-1'), getByTestId('agent-2')].map((el) => el.textContent))
    .toEqual(['10', '3', '65']);

  commits = 0;
  act(() => {
    vi.advanceTimersByTime(1000);
  });

  expect(commits).toBe(1);
  expect([getByTestId('tab'), getByTestId('agent-1'), getByTestId('agent-2')].map((el) => el.textContent))
    .toEqual(['11', '4', '66']);
  setIntervalSpy.mockRestore();
});

it('stops the timer once no clock runs, and starts it again for the next one', () => {
  const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
  const now = Date.now();
  const { rerender, getByTestId } = render(<Clock id="tab" startedAt={now} />);

  rerender(<Clock id="tab" startedAt={null} />);
  expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(getByTestId('tab').textContent).toBe('0');

  rerender(<Clock id="tab" startedAt={Date.now() - 2_000} />);
  expect(getByTestId('tab').textContent).toBe('2');
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(getByTestId('tab').textContent).toBe('3');
  clearIntervalSpy.mockRestore();
});
