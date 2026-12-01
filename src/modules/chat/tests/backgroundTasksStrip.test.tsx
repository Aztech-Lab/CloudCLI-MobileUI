import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { i18n } from '@/modules/i18n';
import { StripInSession } from '@/modules/chat/tests/fixtures/StripInSession';
import { describeRunningCount, listStripTasks, orderNewestFirst } from '@/modules/chat/utils/backgroundTasksStrip';
import { visibleCountToReveal } from '@/modules/chat/hooks/useChatSessionState';
import { SESSION_MESSAGES_PAGE_SIZE } from '@/modules/chat/utils/sessionMessagePagination';
import type { ChatMessage } from '@/shared/types';

/** Opens the multi-task strip's list from its toggle. */
const expandStrip = () => fireEvent.click(screen.getByRole('button', { expanded: false }));

/** The text of every task chip on show, top to bottom, leaving out the toggle. */
const chipTexts = () => screen.getAllByRole('button')
  .filter((button) => !button.hasAttribute('aria-expanded') && button.getAttribute('aria-label') !== 'Stop')
  .map((button) => button.textContent);

const toolRow = (overrides: Partial<ChatMessage>): ChatMessage => ({
  type: 'assistant',
  content: '',
  timestamp: '2026-08-21T10:32:10.000Z',
  isToolUse: true,
  ...overrides,
});

describe('the background tasks strip', () => {
  it('lists a running workflow and a running agent with what each has got to', () => {
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[
          toolRow({ toolName: 'Read', toolId: 'toolu_read', toolInput: '{}' }),
          toolRow({
            toolName: 'Workflow',
            toolId: 'toolu_workflow_1',
            taskStatus: { status: 'running', workflowName: 'frontend-architecture-audit', summary: 'Verify 3/6' },
          }),
          toolRow({
            toolName: 'Agent',
            toolId: 'toolu_agent_1',
            isSubagentContainer: true,
            taskStatus: { status: 'running', description: 'Survey the repo', usage: { totalTokens: 1, toolUses: 12, durationMs: 1 } },
          }),
          // Finished: the live notification has landed.
          toolRow({
            toolName: 'Workflow',
            toolId: 'toolu_workflow_2',
            taskStatus: { status: 'completed', workflowName: 'review-p1' },
          }),
        ]}
      />,
    );

    // Newest first: rows stamped in the same second were launched in transcript order.
    expandStrip();
    expect(chipTexts()).toEqual([
      'AgentSurvey the repo· 12 tools',
      'Workflowfrontend-architecture-audit· Verify 3/6',
    ]);
  });

  it('says how many of a workflow\'s agents have finished and which one it is on', () => {
    // Once the stream reports on the run's agents, that beats its summary —
    // which only restates the workflow's description.
    render(
      <StripInSession
        onReveal={() => {}}
        onLoadAll={() => {}}
        sessionId="session-1"
        sendMessage={() => {}}
        messages={[
          toolRow({
            toolName: 'Workflow',
            toolId: 'toolu_workflow_1',
            taskStatus: {
              status: 'running',
              workflowName: 'frontend-architecture-audit',
              summary: 'Evidence-based audit of the frontend',
              agents: [
                { index: 0, label: 'audit:chat', agentId: 'aa1e064cf8bd159d6', state: 'done', startedAt: 1 },
                { index: 1, label: 'audit:sidebar', agentId: 'a9cfe29aa8f2afcbf', state: 'running', startedAt: 2 },
                { index: 2, label: 'audit:files', agentId: 'ab89f2cde612a51b1', state: 'failed', startedAt: 3 },
                { index: 3, label: 'synthesize', state: 'queued' },
              ],
            },
          }),
        ]}
      />,
    );

    expect(screen.getByRole('button').textContent).toBe('Workflowfrontend-architecture-audit· 2/4 agents · audit:sidebar');
  });

  it('calls a running Monitor a monitor, not an agent', () => {
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[
          toolRow({
            toolName: 'Monitor',
            toolId: 'toolu_monitor_1',
            taskStatus: { status: 'running', taskId: 'm1', description: 'Watch camera events' },
          }),
        ]}
      />,
    );

    expect(screen.getAllByRole('button')[0].textContent).toBe('MonitorWatch camera events');
  });

  it('renders nothing when no task is running', () => {
    const { container } = render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[
          toolRow({ toolName: 'Read', toolId: 'toolu_read', toolInput: '{}' }),
          toolRow({
            toolName: 'Workflow',
            toolId: 'toolu_workflow_2',
            workflow: { runId: 'wf_1', name: 'review-p1', status: 'completed', agents: [], agentCounts: { total: 0, completed: 0, failed: 0, running: 0, stopped: 0 } },
          }),
        ]}
      />,
    );

    expect(container.innerHTML).toBe('');
  });

  it('keeps a workflow the last history load left running, before any live event', () => {
    // A page reloaded mid-run: the store has no task events yet, but the
    // backend read the journal and knows the run is still going.
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[
          toolRow({
            toolName: 'Workflow',
            toolId: 'toolu_workflow_1',
            workflow: {
              runId: 'wf_1',
              name: 'frontend-architecture-audit',
              status: 'running',
              agents: [
                { id: 'a1', status: 'completed' },
                { id: 'a2', status: 'running' },
              ],
              agentCounts: { total: 2, completed: 1, failed: 0, running: 1, stopped: 0 },
            },
          }),
        ]}
      />,
    );

    expect(screen.getByRole('button').textContent).toBe('Workflowfrontend-architecture-audit· 1/2');
  });

  it('asks the pane to reveal the task\'s row when its chip is clicked', () => {
    // The row may be outside the visible window or in an unmounted lazy row,
    // so the strip cannot reach it with an element lookup of its own; the
    // pane's session state widens the window and scrolls the row's wrapper.
    const onReveal = vi.fn();
    const row = toolRow({
      toolName: 'Workflow',
      toolId: 'toolu_workflow_1',
      taskStatus: { status: 'running', workflowName: 'frontend-architecture-audit' },
    });

    render(<StripInSession sessionId="session-1" sendMessage={() => {}} onReveal={onReveal} onLoadAll={() => {}} messages={[row]} />);

    fireEvent.click(screen.getByRole('button'));
    expect(onReveal).toHaveBeenCalledWith(row);
  });

  it('clips a long progress summary inside the chip and keeps the whole text in the title', () => {
    // The progress span was `flex-shrink-0`: a summary of a few dozen words
    // ran out of the chip's background and across the transcript.
    const summary = 'Phase 2 of 6: three agents in sequence review the composer, the transcript and the sidebar for overflow';
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[toolRow({
          toolName: 'Workflow',
          toolId: 'toolu_workflow_1',
          toolInput: JSON.stringify({ description: 'Audit the frontend', script: '' }),
          taskStatus: { status: 'running', workflowName: 'frontend-architecture-audit', summary },
        })]}
      />,
    );

    const chip = screen.getByRole('button');
    const progress = chip.lastElementChild as HTMLElement;
    expect(progress.textContent).toBe(`· ${summary}`);
    expect(progress.className).toContain('truncate');
    expect(progress.className).toContain('min-w-0');
    expect(progress.className).not.toContain('flex-shrink-0');
    expect(chip.title).toBe(`Workflow · frontend-architecture-audit · ${summary}`);
    expect(chip.parentElement?.className).toContain('max-w-full');
  });

  it('does not repeat the launch\'s description as progress', () => {
    // A workflow's first progress report carries its own description as the
    // summary, which the card already shows in its header and the chip in
    // its name; as progress it is only noise, and long.
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[
          toolRow({
            toolName: 'Workflow',
            toolId: 'toolu_workflow_1',
            toolInput: JSON.stringify({ description: 'Evidence-based audit of the frontend', script: '' }),
            taskStatus: { status: 'running', workflowName: 'audit', summary: 'Evidence-based audit of the frontend' },
          }),
          toolRow({
            toolName: 'Agent',
            toolId: 'toolu_agent_1',
            isSubagentContainer: true,
            taskStatus: { status: 'running', description: 'Survey the repo', summary: 'Survey the repo' },
          }),
        ]}
      />,
    );

    expandStrip();
    expect(chipTexts()).toEqual([
      'AgentSurvey the repo',
      'Workflowaudit',
    ]);
  });

  it('knows the launch\'s description from the script\'s meta header when the input has none', () => {
    // The CLI does not pass a workflow's description as tool input; it is in
    // the script's `export const meta`, and the run's first summary restates it.
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[
          toolRow({
            toolName: 'Workflow',
            toolId: 'toolu_workflow_1',
            toolInput: JSON.stringify({ script: "export const meta = {\n  name: 'audit',\n  description: 'Evidence-based audit of the frontend',\n}\nreturn 1" }),
            taskStatus: { status: 'running', workflowName: 'audit', summary: 'Evidence-based audit of the frontend' },
          }),
        ]}
      />,
    );

    expect(screen.getByRole('button').textContent).toBe('Workflowaudit');
  });

  it('stops a task over the websocket from its chip, by the id its events or acknowledgement named', () => {
    const sendMessage = vi.fn();
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={sendMessage}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[
          // Named by the live start event.
          toolRow({
            toolName: 'Workflow',
            toolId: 'toolu_workflow_1',
            taskStatus: { status: 'running', taskId: 'wxkj4kcvd', workflowName: 'audit' },
          }),
          // Named only by the launch acknowledgement: the page loaded after
          // the start event went by. A real async agent's acknowledgement
          // carries no `taskId` — its `agentId` is the task's id.
          toolRow({
            toolName: 'Agent',
            toolId: 'toolu_agent_1',
            subagent: { id: 'a1', description: 'Survey the repo', status: 'running' },
            toolResult: { content: '', isError: false, toolUseResult: { isAsync: true, agentId: 'a1' } },
          }),
          // A backgrounded command's acknowledgement spells it differently.
          toolRow({
            toolName: 'Bash',
            toolId: 'toolu_bash_1',
            taskStatus: { status: 'running', description: 'npm test' },
            toolResult: { content: '', isError: false, toolUseResult: { backgroundTaskId: 'b5xsbzu5k' } },
          }),
          // Nothing has named this one, so nothing can stop it.
          toolRow({
            toolName: 'Agent',
            toolId: 'toolu_agent_2',
            subagent: { id: '', description: 'Unnamed', status: 'running' },
          }),
        ]}
      />,
    );

    expandStrip();
    const stops = screen.getAllByRole('button', { name: 'Stop' });
    expect(stops).toHaveLength(3);
    stops.forEach((stop) => fireEvent.click(stop));

    // Newest first.
    expect(sendMessage.mock.calls.map(([frame]) => frame)).toEqual([
      { type: 'chat.stop-task', sessionId: 'session-1', taskId: 'b5xsbzu5k' },
      { type: 'chat.stop-task', sessionId: 'session-1', taskId: 'a1' },
      { type: 'chat.stop-task', sessionId: 'session-1', taskId: 'wxkj4kcvd' },
    ]);
  });
});

describe('the background tasks strip, for a task whose launch row is not loaded', () => {
  const tasks = [
    { taskId: 'wxkj4kcvd', toolUseId: 'toolu_workflow_1', taskType: 'local_workflow', description: 'Audit the frontend', workflowName: 'audit', startedAt: 1 },
    // Launched by one of the workflow's agents: its business, not the session's.
    { taskId: 'b5xsbzu5k', toolUseId: 'toolu_inner', taskType: 'local_bash', description: 'Sleep for 60 seconds', startedAt: 2, nested: true },
  ];

  it('lists it from the activity map, loads the transcript on click, and can stop it', () => {
    // A reload of a long session loads its last page; a workflow launched
    // pages earlier has no row here, but the running-sessions poll knows it.
    const sendMessage = vi.fn();
    const onLoadAll = vi.fn();
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={sendMessage}
        onReveal={() => {}}
        onLoadAll={onLoadAll}
        messages={[toolRow({ toolName: 'Read', toolId: 'toolu_read', toolInput: '{}' })]}
        tasks={tasks}
      />,
    );

    const chips = screen.getAllByRole('button');
    expect(chips.map((chip) => chip.textContent)).toEqual(['Workflowaudit', '']);
    expect(chips[0]?.title).toBe('Workflow · audit · Launched earlier in this conversation; click to load it');
    fireEvent.click(chips[0]!);
    expect(onLoadAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(sendMessage).toHaveBeenCalledWith({ type: 'chat.stop-task', sessionId: 'session-1', taskId: 'wxkj4kcvd' });
  });

  it('defers to the loaded row once the transcript has it, settled or not', () => {
    // The row is the word on its task: a settled one must not come back as
    // a chip from a poll that has not caught up.
    const { container } = render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[toolRow({
          toolName: 'Workflow',
          toolId: 'toolu_workflow_1',
          taskStatus: { status: 'completed', taskId: 'wxkj4kcvd', workflowName: 'audit' },
        })]}
        tasks={tasks}
      />,
    );

    expect(container.innerHTML).toBe('');
  });
});

describe('the background tasks strip, for tasks only the activity map has a word on', () => {
  it('lists a backgrounded command whose loaded launch row has no status of its own', () => {
    // A backgrounded command's row from history says nothing about its task
    // until a live event does; the poll knows it is running, and the ✕ is
    // the only way to stop it.
    const sendMessage = vi.fn();
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={sendMessage}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[toolRow({
          toolName: 'Bash',
          toolId: 'toolu_bash_1',
          toolInput: JSON.stringify({ command: 'npm test', run_in_background: true }),
          toolResult: { content: '', isError: false, toolUseResult: { backgroundTaskId: 'b5xsbzu5k' } },
        })]}
        tasks={[{ taskId: 'b5xsbzu5k', toolUseId: 'toolu_bash_1', taskType: 'local_bash', description: 'npm test', startedAt: 1 }]}
      />,
    );

    expect(screen.getAllByRole('button').map((chip) => chip.textContent)).toEqual(['Commandnpm test', '']);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(sendMessage).toHaveBeenCalledWith({ type: 'chat.stop-task', sessionId: 'session-1', taskId: 'b5xsbzu5k' });
  });

  it('draws a task one of the session\'s agents launched without offering to load a row it has none of', () => {
    const onLoadAll = vi.fn();
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={onLoadAll}
        messages={[toolRow({
          toolName: 'Workflow',
          toolId: 'toolu_workflow_1',
          taskStatus: { status: 'completed', taskId: 'wxkj4kcvd', workflowName: 'audit' },
        })]}
        tasks={[{ taskId: 'b5xsbzu5k', toolUseId: 'toolu_inner', taskType: 'local_bash', description: 'Sleep for 60 seconds', startedAt: 2, nested: true }]}
      />,
    );

    // The chip is a plain label with the Stop beside it: nothing to click into.
    expect(screen.getAllByRole('button').map((chip) => chip.getAttribute('aria-label'))).toEqual(['Stop']);
    const chip = screen.getByTitle(/Launched by one of this session's agents/);
    expect(chip.textContent).toBe('CommandSleep for 60 seconds');
    fireEvent.click(chip);
    expect(onLoadAll).not.toHaveBeenCalled();
  });

  it('counts one agent in the singular', () => {
    render(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[toolRow({
          toolName: 'Workflow',
          toolId: 'toolu_workflow_1',
          taskStatus: { status: 'running', workflowName: 'audit', agents: [{ index: 0, label: 'only', agentId: 'a1', state: 'running' }] },
        })]}
      />,
    );

    expect(screen.getByRole('button').textContent).toBe('Workflowaudit· 0/1 agent · only');
  });
});

describe('visibleCountToReveal', () => {
  it('keeps the window when the row is already inside it', () => {
    // 942 rows, window of 100: row 900 has 42 rows after it, itself included.
    expect(visibleCountToReveal(942, 900, 100)).toBe(100);
  });

  it('widens the window to the row plus a page of context when it is not', () => {
    // Row 106 of 942 needs 836 rows shown; a page more gives it some context above.
    expect(visibleCountToReveal(942, 106, 100)).toBe(836 + SESSION_MESSAGES_PAGE_SIZE);
  });
});

// [local] Stop in the composer ends only the current reply; the strip is where
// all background work is stopped at once, behind a confirming second tap.
describe('stop all background work', () => {
  const runningAgent = toolRow({
    toolName: 'Agent',
    toolId: 'toolu_agent_1',
    isSubagentContainer: true,
    taskStatus: { status: 'running', taskId: 'a1', description: 'Survey the repo' },
  });
  const secondAgent = toolRow({
    toolName: 'Agent',
    toolId: 'toolu_agent_2',
    isSubagentContainer: true,
    taskStatus: { status: 'running', taskId: 'a2', description: 'Review the diff' },
  });
  const twoAgents = [runningAgent, secondAgent];

  it('is not offered for a single task, whose own ✕ stops all there is', () => {
    render(
      <StripInSession sessionId="session-1" sendMessage={() => {}} onReveal={() => {}} onLoadAll={() => {}} messages={[runningAgent]} />,
    );
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Stop all background work/ })).toBeNull();
  });

  it('asks for a second tap, then stops every task of the session', () => {
    const sendMessage = vi.fn();
    render(
      <StripInSession sessionId="session-1" sendMessage={sendMessage} onReveal={() => {}} onLoadAll={() => {}} messages={twoAgents} />,
    );
    expandStrip();

    fireEvent.click(screen.getByRole('button', { name: /Stop all background work/ }));
    expect(sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Tap again to stop all/ }));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ type: 'chat.stop-all-background', sessionId: 'session-1' });
  });

  it('forgets the first tap after a while', () => {
    vi.useFakeTimers();
    try {
      const sendMessage = vi.fn();
      render(
        <StripInSession sessionId="session-1" sendMessage={sendMessage} onReveal={() => {}} onLoadAll={() => {}} messages={twoAgents} />,
      );
      expandStrip();
      fireEvent.click(screen.getByRole('button', { name: /Stop all background work/ }));
      act(() => { vi.advanceTimersByTime(5000); });
      fireEvent.click(screen.getByRole('button', { name: /Stop all background work/ }));
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not offered without a session or a task it could stop', () => {
    const { rerender } = render(
      <StripInSession sessionId={null} sendMessage={() => {}} onReveal={() => {}} onLoadAll={() => {}} messages={twoAgents} />,
    );
    expandStrip();
    expect(screen.queryByRole('button', { name: /Stop all background work/ })).toBeNull();
    rerender(
      <StripInSession
        sessionId="session-1"
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={['toolu_x', 'toolu_y'].map((toolId) => toolRow({ toolName: 'Agent', toolId, isSubagentContainer: true, taskStatus: { status: 'running', description: 'No id yet' } }))}
      />,
    );
    expandStrip();
    expect(screen.queryByRole('button', { name: /Stop all background work/ })).toBeNull();
  });
});

// Two or more tasks collapse to the newest, with a "3 running" toggle that
// opens the others as a vertical list (docs/fork/background-tasks-strip.md).
describe('the background tasks strip, with several tasks running', () => {
  const agentAt = (toolId: string, taskId: string, description: string, timestamp: string) => toolRow({
    toolName: 'Agent',
    toolId,
    timestamp,
    isSubagentContainer: true,
    taskStatus: { status: 'running', taskId, description },
  });
  const oldest = agentAt('toolu_a', 'a1', 'Survey the repo', '2026-08-21T10:30:00.000Z');
  const middle = agentAt('toolu_b', 'b1', 'Review the diff', '2026-08-21T10:31:00.000Z');
  const newest = agentAt('toolu_c', 'c1', 'Write the tests', '2026-08-21T10:32:00.000Z');
  const strip = (props: Partial<React.ComponentProps<typeof StripInSession>> = {}) => (
    <StripInSession
      sessionId="session-1"
      sendMessage={() => {}}
      onReveal={() => {}}
      onLoadAll={() => {}}
      messages={[oldest, middle, newest]}
      {...props}
    />
  );

  it('shows only the newest task until the toggle opens the list, and closes it again', () => {
    render(strip());

    const toggle = screen.getByRole('button', { name: '3 running' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(chipTexts()).toEqual(['AgentWrite the tests']);
    expect(screen.queryByRole('button', { name: /Stop all background work/ })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(chipTexts()).toEqual(['AgentWrite the tests', 'AgentReview the diff', 'AgentSurvey the repo', 'Stop all background work']);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(chipTexts()).toEqual(['AgentWrite the tests']);
  });

  it('says how many are running, the one shown included', () => {
    const { rerender } = render(strip({ messages: [oldest, newest] }));
    expect(screen.getByRole('button', { expanded: false }).querySelector('[data-slot="bg-tasks-count"]')?.textContent).toBe('2 running');
    rerender(strip());
    expect(screen.getByRole('button', { expanded: false }).textContent).toBe('3 running');
  });

  it('is a disclosure: the toggle names the list it controls and the list says whether it is open', () => {
    const { container } = render(strip());
    const toggle = screen.getByRole('button', { expanded: false });
    const list = container.querySelector('[data-slot="bg-tasks-list"]')!;

    expect(toggle.getAttribute('data-slot')).toBe('bg-tasks-toggle');
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
    expect(list.getAttribute('data-state')).toBe('closed');
    expect(list.getAttribute('aria-hidden')).toBe('true');

    fireEvent.click(toggle);
    expect(list.getAttribute('data-state')).toBe('open');
    expect(list.getAttribute('aria-hidden')).toBe('false');
    expect(screen.getByRole('status', { name: 'Background tasks' }).getAttribute('data-slot')).toBe('bg-tasks');
  });

  it('closes by itself once one task is left, and stays closed when a second starts again', () => {
    const { rerender } = render(strip({ messages: [oldest, newest] }));
    expandStrip();

    rerender(strip({ messages: [newest] }));
    expect(screen.queryByRole('button', { expanded: true })).toBeNull();
    expect(screen.queryByRole('button', { expanded: false })).toBeNull();
    expect(chipTexts()).toEqual(['AgentWrite the tests']);

    rerender(strip({ messages: [oldest, newest] }));
    expect(screen.getByRole('button', { name: '2 running' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('opens per session: another session\'s strip starts collapsed', () => {
    const { rerender } = render(strip());
    expandStrip();
    rerender(strip({ sessionId: 'session-2' }));
    expect(screen.getByRole('button', { name: '3 running' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('stops each task from its own row, collapsed or open', () => {
    const sendMessage = vi.fn();
    render(strip({ sendMessage }));

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(sendMessage).toHaveBeenLastCalledWith({ type: 'chat.stop-task', sessionId: 'session-1', taskId: 'c1' });

    expandStrip();
    screen.getAllByRole('button', { name: 'Stop' }).forEach((stop) => fireEvent.click(stop));
    expect(sendMessage.mock.calls.map(([frame]) => frame.taskId)).toEqual(['c1', 'c1', 'b1', 'a1']);
  });

  it('offers stop all at the foot of the open list, still behind a second tap', () => {
    const sendMessage = vi.fn();
    const { container } = render(strip({ sendMessage }));
    expandStrip();

    const stopAll = screen.getByRole('button', { name: /Stop all background work/ });
    expect(container.querySelector('[data-slot="bg-tasks-list"]')?.contains(stopAll)).toBe(true);
    fireEvent.click(stopAll);
    expect(sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Tap again to stop all/ }));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ type: 'chat.stop-all-background', sessionId: 'session-1' });
  });

  it('leaves one running task as it was: no toggle, no list', () => {
    const { container } = render(strip({ messages: [newest] }));
    expect(screen.queryByRole('button', { expanded: false })).toBeNull();
    expect(container.querySelector('[data-slot="bg-tasks-list"]')).toBeNull();
  });
});

describe('orderNewestFirst', () => {
  it('puts the latest start first and, on a tie, the later entry', () => {
    const entries = [{ id: 'a', startedAt: 1 }, { id: 'b', startedAt: 3 }, { id: 'c', startedAt: 2 }, { id: 'd', startedAt: 3 }];
    expect(orderNewestFirst(entries).map(({ id }) => id)).toEqual(['d', 'b', 'c', 'a']);
    expect(entries.map(({ id }) => id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('listStripTasks', () => {
  const row = toolRow({
    toolName: 'Agent',
    toolId: 'toolu_agent_1',
    timestamp: '2026-08-21T10:32:10.000Z',
    isSubagentContainer: true,
    taskStatus: { status: 'running', taskId: 'a1', description: 'Survey the repo' },
  });
  const rowStartedAt = Date.parse('2026-08-21T10:32:10.000Z');

  it('merges loaded rows and mapped tasks by start time, the newest first', () => {
    const entries = listStripTasks([row], [
      { taskId: 'w_old', toolUseId: 'toolu_old', taskType: 'local_workflow', description: 'Audit', startedAt: rowStartedAt - 1 },
      { taskId: 'w_new', toolUseId: 'toolu_new', taskType: 'local_workflow', description: 'Audit', startedAt: rowStartedAt + 1 },
    ]);
    expect(entries.map(({ source, key }) => [source, key])).toEqual([['map', 'w_new'], ['row', 'toolu_agent_1'], ['map', 'w_old']]);
  });

  it('names the id to stop each by, and none for a task that cannot be stopped from here', () => {
    const entries = listStripTasks([row], [
      { taskId: 'codex_1', toolUseId: 'toolu_codex', taskType: 'local_agent', description: 'Codex', startedAt: 1, stoppable: false },
    ]);
    expect(entries.map(({ key, stopTaskId }) => [key, stopTaskId])).toEqual([['toolu_agent_1', 'a1'], ['codex_1', undefined]]);
  });
});

describe('describeRunningCount', () => {
  it('counts in the reader\'s language', async () => {
    // Only English is bundled; the others register once loaded.
    await i18n.loadLanguages(['zh-CN', 'zh-TW']);
    expect(describeRunningCount(3, i18n.getFixedT('en'))).toBe('3 running');
    expect(describeRunningCount(2, i18n.getFixedT('zh-CN'))).toBe('2 个运行中');
    expect(describeRunningCount(2, i18n.getFixedT('zh-TW'))).toBe('2 個執行中');
  });
});
