import assert from 'node:assert/strict';

import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, test } from 'vitest';

import '@/modules/i18n';
import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import { TranscriptItemView } from '@/modules/chat/transcript/TranscriptItemView';
import { formatAnsweringModelLabel, formatModelName, modelFamilyOf } from '@/modules/chat/utils/modelLabel';
import { projectTranscript } from '@/modules/chat/utils/transcriptTurns';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { ChatMessage, NormalizedMessage } from '@/shared/types';

// The model ids that actually appear on assistant rows in real Claude Code
// transcripts, taken from a ~86k-row sample of this machine's `~/.claude`.
describe('the label a reported model is shortened to', () => {
  it('names the family for a dated or undated id', () => {
    expect(formatAnsweringModelLabel('claude-opus-5')).toBe('Opus');
    expect(formatAnsweringModelLabel('claude-sonnet-5')).toBe('Sonnet');
    expect(formatAnsweringModelLabel('claude-haiku-4-5-20251001')).toBe('Haiku');
    expect(formatAnsweringModelLabel('claude-fable-5-1')).toBe('Fable');
    expect(formatAnsweringModelLabel('opus')).toBe('Opus');
  });

  it('keeps a 1M-context id distinct from the base model if one is ever reported', () => {
    // Claude Code writes the base id on assistant rows today, so this guards
    // the mapping rather than describing current transcripts: the same family
    // at a different context window and price must not read as the base.
    expect(formatAnsweringModelLabel('claude-opus-5[1m]')).toBe('Opus 1M');
    expect(formatAnsweringModelLabel('claude-opus-5')).toBe('Opus');
  });

  it('shows an unrecognized id verbatim rather than dropping it', () => {
    expect(formatAnsweringModelLabel('grok-4.6')).toBe('grok-4.6');
  });

  it('has nothing to show when the provider reported no model', () => {
    expect(formatAnsweringModelLabel(undefined)).toBeNull();
    expect(formatAnsweringModelLabel('   ')).toBeNull();
  });
});

describe('the family a model belongs to', () => {
  it('reads it from an id or an alias, and has none for another vendor', () => {
    expect(modelFamilyOf('claude-fable-5-2')).toBe('fable');
    expect(modelFamilyOf('opus[1m]')).toBe('opus');
    expect(modelFamilyOf('Sonnet')).toBe('sonnet');
    expect(modelFamilyOf('claude-haiku-4-5-20251001')).toBe('haiku');
    expect(modelFamilyOf('gpt-5.5')).toBeNull();
    expect(modelFamilyOf(undefined)).toBeNull();
  });
});

describe('the name the model menu shows for a bare id', () => {
  it('reads a pinned Claude id as family and version', () => {
    expect(formatModelName('claude-opus-4-5')).toBe('Opus 4.5');
    expect(formatModelName('claude-haiku-4-5-20251001')).toBe('Haiku 4.5');
    expect(formatModelName('claude-opus-5')).toBe('Opus 5');
    expect(formatModelName('claude-sonnet-5-5[1m]')).toBe('Sonnet 5.5 1M');
  });

  it('leaves a display name, an alias and another vendor\'s id as they are', () => {
    expect(formatModelName('Opus 5.5')).toBe('Opus 5.5');
    expect(formatModelName('Default (recommended)')).toBe('Default (recommended)');
    expect(formatModelName('opus[1m]')).toBe('opus[1m]');
    expect(formatModelName('gpt-5.5')).toBe('gpt-5.5');
  });
});

const normalized = (overrides: Partial<NormalizedMessage>): NormalizedMessage => ({
  id: 'row-1',
  sessionId: 'session-1',
  timestamp: '2026-08-19T12:00:00.000Z',
  provider: 'claude',
  kind: 'text',
  role: 'assistant',
  content: 'Here is the plan.',
  ...overrides,
});

test('the model the backend reported survives the conversion into a rendered message', () => {
  const [reply] = normalizedToChatMessages([normalized({ model: 'claude-opus-5' })]);
  assert.equal(reply?.model, 'claude-opus-5');

  // A reply the provider named no model for must not inherit one.
  const [unlabelled] = normalizedToChatMessages([normalized({ id: 'row-2', model: undefined })]);
  assert.equal(unlabelled?.model, undefined);
});

const renderTurn = (messages: ChatMessage[]) =>
  render(
    <UiPreferencesProvider>
      {projectTranscript(messages, { showThinking: true, isProcessing: false }).map((item, index) => (
        <TranscriptItemView key={index} item={item} createDiff={() => []} provider="claude" />
      ))}
    </UiPreferencesProvider>,
  );

const ask: ChatMessage = { type: 'user', content: 'Plan the refactor.', timestamp: '2026-08-19T11:59:00.000Z' };

describe('the model label on the turn end', () => {
  it('names the model that answered, beside the copy control', () => {
    const { container } = renderTurn([
      ask,
      { type: 'assistant', content: 'Here is the plan.', timestamp: '2026-08-19T12:00:00.000Z', model: 'claude-opus-5' },
    ]);

    const label = container.querySelector('[title="Answered by claude-opus-5"]');
    assert.ok(label, 'the turn end must carry the model the provider reported');
    assert.equal(label?.textContent, 'Opus');
    assert.ok(label?.closest('[data-slot="turn-meta"]'), 'once, on the turn end, not on the prose');
  });

  it('shows nothing for a reply the provider reported no model for', () => {
    // A row Claude Code fabricated locally — the usage-limit notice — reaches
    // the client with no model, and a guessed label would claim a request that
    // never ran.
    const { container } = renderTurn([
      ask,
      { type: 'assistant', content: 'Claude usage limit reached.', timestamp: '2026-08-19T12:00:00.000Z' },
    ]);

    assert.equal(container.querySelector('[title^="Answered by"]'), null);
  });

  it('leaves the user turn unlabelled', () => {
    const { container } = renderTurn([ask]);

    assert.equal(container.querySelector('[title^="Answered by"]'), null);
  });
});
