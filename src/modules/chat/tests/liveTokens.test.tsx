import { act, render } from '@testing-library/react';
import React from 'react';
import { describe, expect, it } from 'vitest';

import '@/modules/i18n';
import ActivityIndicator from '@/modules/chat/composer/ActivityIndicator';
import { TranscriptSessionContext } from '@/modules/chat/context/TranscriptSessionContext';
import { liveTokensStore } from '@/modules/chat/hooks/useLiveTokens';
import { pickAgentOutputTokens } from '@/modules/chat/hooks/useAgentMetrics';
import { StripInSession } from '@/modules/chat/tests/fixtures/StripInSession';
import { SubagentPanel } from '@/modules/chat/tools/SubagentPanel';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';
import { formatTokenCount } from '@/modules/chat/utils/liveMetrics';
import type { ChatMessage, LiveTaskStatus, SessionActivity, SubagentInfo, ToolResult } from '@/shared/types';

/**
 * [local] The live output-token counts (docs/fork/LIVE_TOKENS.md): the turn's
 * beside the activity tab's time, and each agent's on its card and its strip
 * chip, with the agent's time on its card.
 */

let sessionCounter = 0;
/** A session no other test has written counts for: the store is module-level. */
const freshSession = () => `live-tokens-session-${sessionCounter++}`;

describe('formatTokenCount', () => {
  it.each([
    [0, '0'],
    [7, '7'],
    [999, '999'],
    [1_000, '1.0k'],
    [1_449, '1.4k'],
    [1_450, '1.4k'],
    [9_949, '9.9k'],
    [9_950, '10k'],
    [12_345, '12k'],
    [999_499, '999k'],
    [999_500, '1.0M'],
    [2_340_000, '2.3M'],
    [12_600_000, '13M'],
  ])('writes %d as %s', (tokens, written) => {
    expect(formatTokenCount(tokens)).toBe(written);
  });
});

const turn = (): SessionActivity => ({ statusText: 'Analyzing', canInterrupt: true, startedAt: Date.now() - 10_000 });
const tokensSlot = (container: HTMLElement) => container.querySelector('[data-slot="activity-tokens"]');

describe('the activity tab\'s token count', () => {
  it('stays hidden until the turn\'s first token, then follows the time', () => {
    const sessionId = freshSession();
    const { container } = render(<ActivityIndicator activity={turn()} sessionId={sessionId} />);
    expect(tokensSlot(container)).toBeNull();

    act(() => liveTokensStore.apply(sessionId, { turnOutputTokens: 1_412, agentOutputTokens: {} }));

    expect(tokensSlot(container)?.textContent).toBe('· ↓ 1.4k');
    expect(container.textContent).toMatch(/Analyzing…10s· ↓ 1\.4k$/);
  });

  it('starts every turn hidden again', () => {
    const sessionId = freshSession();
    const { container } = render(<ActivityIndicator activity={turn()} sessionId={sessionId} />);
    act(() => liveTokensStore.apply(sessionId, { turnOutputTokens: 900, agentOutputTokens: {} }));
    expect(tokensSlot(container)?.textContent).toBe('· ↓ 900');

    act(() => liveTokensStore.endTurn(sessionId));
    expect(tokensSlot(container)).toBeNull();

    // A turn's end published by the server, as a frame, hides it too.
    act(() => liveTokensStore.apply(sessionId, { turnOutputTokens: 40, agentOutputTokens: {} }));
    act(() => liveTokensStore.apply(sessionId, { turnOutputTokens: null, agentOutputTokens: {} }));
    expect(tokensSlot(container)).toBeNull();
  });

  it('shows only the viewed session\'s count, and none for background work', () => {
    const viewed = freshSession();
    const other = freshSession();
    const { container, rerender } = render(<ActivityIndicator activity={turn()} sessionId={viewed} />);
    act(() => liveTokensStore.apply(other, { turnOutputTokens: 5_000, agentOutputTokens: {} }));
    expect(tokensSlot(container)).toBeNull();

    act(() => liveTokensStore.apply(viewed, { turnOutputTokens: 5_000, agentOutputTokens: {} }));
    rerender(<ActivityIndicator activity={{ ...turn(), background: true, tasks: [] }} sessionId={viewed} />);
    expect(tokensSlot(container)).toBeNull();
  });

  it('lets the label give way, never the numbers', () => {
    const sessionId = freshSession();
    const { container } = render(<ActivityIndicator activity={turn()} sessionId={sessionId} />);
    act(() => liveTokensStore.apply(sessionId, { turnOutputTokens: 12_000, agentOutputTokens: {} }));

    const label = container.querySelector('.animate-shimmer');
    expect(label?.className).toMatch(/\btruncate\b/);
    expect(tokensSlot(container)?.className).toMatch(/\bshrink-0\b/);
  });

  it('ignores counts that are not numbers', () => {
    const sessionId = freshSession();
    liveTokensStore.apply(sessionId, { turnOutputTokens: 'lots', agentOutputTokens: { toolu_x: -3, toolu_y: 12 } });
    expect(liveTokensStore.turnTokens(sessionId)).toBeNull();
    expect(liveTokensStore.agentTokens(sessionId, 'toolu_x')).toBeNull();
    expect(liveTokensStore.agentTokens(sessionId, 'toolu_y')).toBe(12);
  });
});

const createDiff = createCachedDiffCalculator();
const asyncLaunch: ToolResult = {
  content: 'Async agent launched successfully.',
  isError: false,
  toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' },
};

const renderCard = (sessionId: string, props: { subagent?: SubagentInfo; taskStatus?: LiveTaskStatus; launchedAt?: string }) => render(
  <TranscriptSessionContext.Provider value={{ sessionId }}>
    <SubagentPanel
      toolId="toolu_agent_1"
      toolInput={JSON.stringify({ subagent_type: 'Explore', description: 'Survey the repo' })}
      toolResult={asyncLaunch}
      createDiff={createDiff}
      {...props}
    />
  </TranscriptSessionContext.Provider>,
);
const metricsSlot = (container: HTMLElement) => container.querySelector('[data-slot="agent-metrics"]')?.textContent;

describe('an agent card\'s time and tokens', () => {
  it('counts up from the launch while it runs, with the streamed tokens', () => {
    const sessionId = freshSession();
    const launchedAt = new Date(Date.now() - 72_000).toISOString();
    const { container } = renderCard(sessionId, { launchedAt });
    expect(metricsSlot(container)).toBe('· 1m 12s');

    act(() => liveTokensStore.apply(sessionId, { turnOutputTokens: null, agentOutputTokens: { toolu_agent_1: 2_300 } }));
    expect(metricsSlot(container)).toBe('· 1m 12s · ↓ 2.3k');
    expect(container.textContent).toContain('running');
  });

  it('shows the reported duration and the transcript\'s exact count once a reload finds it finished', () => {
    const sessionId = freshSession();
    // Streamed before the reload: the transcript's count replaces the estimate.
    liveTokensStore.apply(sessionId, { turnOutputTokens: null, agentOutputTokens: { toolu_agent_1: 2_000 } });
    const { container } = renderCard(sessionId, {
      launchedAt: new Date(Date.now() - 600_000).toISOString(),
      subagent: { id: 'a1', status: 'completed', outputTokens: 2_345, durationMs: 72_400 },
    });

    expect(metricsSlot(container)).toBe('· 1m 12s · ↓ 2.3k');
  });

  it('settles live on the task notification\'s duration and keeps the streamed count', () => {
    const sessionId = freshSession();
    liveTokensStore.apply(sessionId, { turnOutputTokens: null, agentOutputTokens: { toolu_agent_1: 880 } });
    const { container } = renderCard(sessionId, {
      launchedAt: new Date(Date.now() - 600_000).toISOString(),
      taskStatus: { status: 'completed', usage: { totalTokens: 20_000, toolUses: 2, durationMs: 41_000 } },
    });

    expect(metricsSlot(container)).toBe('· 41s · ↓ 880');
  });

  it('prefers the streamed count while running and the transcript\'s once ended', () => {
    expect(pickAgentOutputTokens(true, 120, 100)).toBe(120);
    expect(pickAgentOutputTokens(true, null, 100)).toBe(100);
    expect(pickAgentOutputTokens(false, 120, 100)).toBe(100);
    expect(pickAgentOutputTokens(false, 120, undefined)).toBe(120);
    expect(pickAgentOutputTokens(false, null, undefined)).toBeNull();
  });
});

describe('a running agent\'s strip chip', () => {
  const agentRow = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
    type: 'assistant',
    content: '',
    timestamp: '2026-08-21T10:32:10.000Z',
    isToolUse: true,
    toolName: 'Agent',
    toolId: 'toolu_agent_1',
    isSubagentContainer: true,
    taskStatus: { status: 'running', description: 'Survey the repo', usage: { totalTokens: 1, toolUses: 12, durationMs: 1 } },
    ...overrides,
  });

  it('shows the streamed count after what it has got to, and never truncates it', () => {
    const sessionId = freshSession();
    const { container } = render(
      <StripInSession sessionId={sessionId} sendMessage={() => {}} onReveal={() => {}} onLoadAll={() => {}} messages={[agentRow()]} />,
    );
    expect(container.querySelector('[data-slot="bg-task-tokens"]')).toBeNull();

    act(() => liveTokensStore.apply(sessionId, { turnOutputTokens: null, agentOutputTokens: { toolu_agent_1: 2_300 } }));

    const tokens = container.querySelector('[data-slot="bg-task-tokens"]');
    expect(tokens?.textContent).toBe('· ↓ 2.3k');
    expect(tokens?.className).toMatch(/\bflex-shrink-0\b/);
    expect(container.querySelector('[data-slot="bg-tasks"] button')?.textContent).toBe('AgentSurvey the repo· 12 tools· ↓ 2.3k');
  });

  it('shows no count for a workflow or a command', () => {
    const sessionId = freshSession();
    liveTokensStore.apply(sessionId, { turnOutputTokens: null, agentOutputTokens: { toolu_bash_1: 50 } });
    const { container } = render(
      <StripInSession
        sessionId={sessionId}
        sendMessage={() => {}}
        onReveal={() => {}}
        onLoadAll={() => {}}
        messages={[agentRow({ toolName: 'Bash', toolId: 'toolu_bash_1', isSubagentContainer: false, taskStatus: { status: 'running', description: 'npm test' } })]}
      />,
    );
    expect(container.querySelector('[data-slot="bg-task-tokens"]')).toBeNull();
  });
});
