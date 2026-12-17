import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import '@/modules/i18n';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/modules/chat/transcript/Reasoning';
import { firstThinkingLine, thinkingSeconds } from '@/modules/chat/utils/thinking';
import type { ChatMessage } from '@/shared/types';

/**
 * A turn's thinking reads as one line, as in the CLI: "Thought 14s" and the
 * summary's first line, which gives way to the whole summary when opened.
 */

afterEach(cleanup);

const at = (iso: string, extra: Partial<ChatMessage> = {}) => ({ type: 'assistant', content: '', timestamp: iso, ...extra }) as ChatMessage;

it('times the thinking from the tool result it read, or the message before', () => {
  const thinking = at('2026-11-27T08:00:20Z', { isThinking: true });
  expect(thinkingSeconds(thinking, at('2026-11-27T08:00:00Z', { toolResult: { content: '', isError: false, timestamp: '2026-11-27T08:00:06Z' } }))).toBe(14);
  expect(thinkingSeconds(thinking, at('2026-11-27T08:00:05Z'))).toBe(15);
  expect(thinkingSeconds(thinking, at('2026-11-27T08:00:19.8Z'))).toBeUndefined();
  expect(thinkingSeconds(thinking, null)).toBeUndefined();
});

it('takes the summary\'s first line without markdown markers', () => {
  expect(firstThinkingLine('\n## **Plan**: check the config\nthen run it')).toBe('Plan: check the config');
  expect(firstThinkingLine('- `ls` first')).toBe('ls first');
});

it('shows label, seconds and summary in one line, and the whole text once opened', () => {
  render(
    <Reasoning duration={14}>
      <ReasoningTrigger summary="check the config first" />
      <ReasoningContent>check the config first, then run the tests</ReasoningContent>
    </Reasoning>,
  );
  const trigger = screen.getByRole('button', { name: 'Thought 14s check the config first' });

  fireEvent.click(trigger);
  // The summary line stays in the row, hidden, so opening moves neither the row's height nor the chevron
  expect(screen.getByRole('button', { name: 'Thought 14s' })).toBe(trigger);
  expect(trigger.querySelector('.reasoning-summary')?.classList.contains('invisible')).toBe(true);
  expect(screen.getByText('check the config first, then run the tests')).toBeTruthy();
});
