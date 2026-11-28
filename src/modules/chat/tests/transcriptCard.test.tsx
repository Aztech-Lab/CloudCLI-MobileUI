import { describe, expect, it } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import ToolGroupContainer from '@/modules/chat/transcript/ToolGroupContainer';
import { SubagentPanel } from '@/modules/chat/tools/SubagentPanel';
import { BashCommandDisplay } from '@/modules/chat/tools/BashCommandDisplay';
import { TranscriptRenderContext } from '@/modules/chat/context/TranscriptRenderContext';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';
import type { ChatMessage, ToolGroupItem } from '@/shared/types';

const createDiff = createCachedDiffCalculator();

const bash = (index: number): ChatMessage => ({
  type: 'assistant',
  isToolUse: true,
  toolName: 'Bash',
  toolId: `toolu_bash_${index}`,
  toolInput: JSON.stringify({ command: `npm run bench -- --engine e${index}`, description: `Bench engine ${index}` }),
  toolResult: { content: `engine e${index}: ok`, isError: false },
  timestamp: `2026-11-27T14:00:0${index}Z`,
} as ChatMessage);

const exporting = (node: React.ReactElement) =>
  render(React.createElement(TranscriptRenderContext.Provider, { value: { isExporting: true } }, node));

const placements = (root: ParentNode) =>
  [...root.querySelectorAll('[data-slot="transcript-card"]')].map((card) => card.getAttribute('data-placement'));

describe('transcript cards', () => {
  it('draws a shell command in the transcript as a card', () => {
    const { container } = render(React.createElement(BashCommandDisplay, { command: 'ls', output: 'a\nb', status: 'completed' }));
    expect(placements(container)).toEqual(['card']);
  });

  it('draws a tool group as one card whose commands are rows, not cards, without a second gutter', () => {
    const group: ToolGroupItem = { _isGroup: true, toolName: 'Bash', messages: [bash(1), bash(2)], timestamp: bash(1).timestamp, preview: 'npm run bench' };
    const { container } = exporting(React.createElement(ToolGroupContainer, {
      group,
      prevMessage: null,
      createDiff,
      getMessageKey: (message: ChatMessage) => String(message.toolId),
      provider: 'claude',
    }));

    expect(placements(container)).toEqual(['card', 'row', 'row']);
    const rows = container.querySelectorAll('[data-slot="transcript-card-rows"] > *');
    expect(rows).toHaveLength(2);
    // The group's own wrapper keeps the transcript gutter; its rows do not add another.
    const rowMessages = container.querySelectorAll('[data-slot="transcript-card-rows"] .chat-message');
    expect([...rowMessages].map((message) => message.classList.contains('px-3'))).toEqual([false, false]);
  });

  it('opens an agent card on its header and draws what it nests as insets', () => {
    render(React.createElement(SubagentPanel, {
      toolId: 'toolu_agent_1',
      toolInput: { description: 'Review the exporter', prompt: 'Review src/export.ts', subagent_type: 'general-purpose' },
      toolResult: { content: 'Two findings.', isError: false },
      activity: [{ kind: 'tool', toolName: 'Bash', toolId: 'toolu_sub_1', toolInput: { command: 'ls' }, toolResult: { content: 'a', isError: false } }],
      createDiff,
    }));

    expect(screen.queryByText('Task')).toBeNull();
    fireEvent.click(screen.getByRole('button', { expanded: false }));

    expect(placements(document)).toEqual(['card', 'inset']);
    const insets = [...document.querySelectorAll('[data-slot="transcript-card-inset-label"]')].map((label) => label.textContent);
    expect(insets).toEqual(['Task', 'Result']);
  });
});
