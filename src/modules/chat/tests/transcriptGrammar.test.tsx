import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import '@/modules/i18n';
import ActivityBlock from '@/modules/chat/transcript/ActivityBlock';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import TurnEnd from '@/modules/chat/transcript/TurnEnd';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';
import { projectTranscript } from '@/modules/chat/utils/transcriptTurns';
import type { ActivityItem, TranscriptItem, TurnEndItem } from '@/modules/chat/utils/transcriptTurns';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { ChatMessage } from '@/shared/types';

/*
 * The transcript grammar as drawn (docs/fork/LAYOUT.md): an activity is one muted line with the
 * files it changed under it, a turn end carries the turn's time, model and copy and its files
 * card, and your bubble's meta row waits for a hover or a tap.
 */

const createDiff = createCachedDiffCalculator();
let second = 0;
const at = () => new Date(Date.UTC(2026, 11, 14, 14, 0, (second += 1))).toISOString();

const call = (toolName: string, input: Record<string, unknown>): ChatMessage => ({
  type: 'assistant',
  content: '',
  timestamp: at(),
  isToolUse: true,
  toolName,
  toolId: `toolu_${second}`,
  toolInput: JSON.stringify(input),
  toolResult: { content: 'ok', isError: false },
});

const turn: ChatMessage[] = [
  { type: 'user', content: 'Stream the exporter.', timestamp: at(), id: 'u1' },
  call('Read', { file_path: '/w/app/src/export/csv.ts' }),
  call('Read', { file_path: '/w/app/src/routes/export.ts' }),
  call('Grep', { pattern: 'exportCsv' }),
  call('Edit', { file_path: '/w/app/src/export/csv.ts', old_string: 'a\nb', new_string: 'a\nB\nc' }),
  call('Write', { file_path: '/w/app/src/export/csv.large.test.ts', content: 'one\ntwo\n' }),
  { type: 'assistant', content: 'The exporter streams.', timestamp: at(), id: 'a1', model: 'claude-opus-4-5' },
];

const items = projectTranscript(turn, { showThinking: true, isProcessing: false });
const ofKind = <K extends TranscriptItem['kind']>(kind: K) =>
  items.find((item) => item.kind === kind) as Extract<TranscriptItem, { kind: K }>;

describe('an activity', () => {
  const activity: ActivityItem = ofKind('activity');

  it('reads as one line, the files it changed listed under it', () => {
    const { container } = render(<ActivityBlock item={activity} createDiff={createDiff} provider="claude" />);

    expect(screen.getByRole('button', { expanded: false }).textContent).toContain('Read 2 files · Searched 1 time');
    const edits = [...container.querySelectorAll('[data-slot="activity-edit"]')];
    expect(edits.map((edit) => edit.getAttribute('data-kind'))).toEqual(['edit', 'new']);
    expect(edits.map((edit) => edit.querySelector('[data-slot="activity-edit-name"]')?.textContent)).toEqual(['csv.ts', 'csv.large.test.ts']);
    expect(container.querySelector('[data-slot="transcript-card"]')).toBeNull();
  });

  it('opens a changed file’s diff from its line', () => {
    const onFileOpen = vi.fn();
    const { container } = render(<ActivityBlock item={activity} createDiff={createDiff} provider="claude" onFileOpen={onFileOpen} />);

    fireEvent.click(container.querySelector('[data-slot="activity-edit"]')!);
    expect(onFileOpen).toHaveBeenCalledWith('/w/app/src/export/csv.ts', { old_string: 'a\nb', new_string: 'a\nB\nc' });
  });

  it('names the call in progress while it is the live end of the turn', () => {
    const reading = { ...call('Read', { file_path: '/w/app/src/export/csv.ts' }), toolResult: undefined };
    const [live] = projectTranscript([turn[0], reading], { showThinking: true, isProcessing: true })
      .filter((item): item is ActivityItem => item.kind === 'activity');
    const { container } = render(<ActivityBlock item={live} createDiff={createDiff} provider="claude" />);

    expect(container.querySelector('[data-slot="activity"]')?.getAttribute('data-live')).toBe('true');
    expect(container.querySelector('[data-slot="activity-text"]')?.textContent).toBe('Reading csv.ts…');
  });

  it('expands to its calls as rows, which take the place of the edit lines', () => {
    const { container } = render(<ActivityBlock item={activity} createDiff={createDiff} provider="claude" />);

    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(container.querySelectorAll('[data-slot="transcript-card-rows"] .chat-message')).toHaveLength(5);
    expect(container.querySelector('[data-slot="activity-edits"]')).toBeNull();
  });
});

describe('a turn end', () => {
  const end: TurnEndItem = ofKind('turn-end');

  it('names the model and offers the turn’s prose to copy', () => {
    const { container } = render(<UiPreferencesProvider><TurnEnd item={end} provider="claude" /></UiPreferencesProvider>);

    expect(container.querySelector('[data-slot="turn-meta"]')?.textContent).toContain('Opus');
    expect(container.querySelector('[data-slot="copy-message"]')).not.toBeNull();
  });

  it('lists each changed file once, marked M or A, and opens its diff on a tap', () => {
    const onFileOpen = vi.fn();
    const { container } = render(
      <UiPreferencesProvider>
        <TurnEnd item={end} provider="claude" onFileOpen={onFileOpen} selectedProject={{ projectId: 'p', displayName: 'app', fullPath: '/w/app' }} />
      </UiPreferencesProvider>,
    );

    expect(container.querySelector('[data-slot="turn-files-header"]')?.textContent).toContain('Changed 2 files');
    const files = [...container.querySelectorAll('[data-slot="turn-file"]')];
    expect(files.map((file) => file.querySelector('[data-slot="turn-file-mark"]')?.textContent)).toEqual(['M', 'A']);
    expect(files.map((file) => file.querySelector('[data-slot="turn-file-folder"]')?.textContent)).toEqual(['src/export/', 'src/export/']);

    fireEvent.click(files[1]);
    expect(onFileOpen).toHaveBeenCalledWith('/w/app/src/export/csv.large.test.ts', { old_string: '', new_string: 'one\ntwo\n' });
  });

  it('never shows an absolute path: files outside the project read relative to the folder they share', () => {
    const outside = (path: string, added: number) => ({ path, kind: 'edit' as const, added, removed: 1, diff: { old_string: 'a', new_string: 'b' } });
    const item = {
      ...end,
      files: [
        outside('/home/me/code/app-wip/src/chat/Turn.tsx', 3),
        outside('/home/me/code/app-wip/docs/LAYOUT.md', 2),
        outside('/w/app/README.md', 1),
      ],
      totals: { added: 6, removed: 3 },
    };
    const { container } = render(
      <UiPreferencesProvider>
        <TurnEnd item={item} provider="claude" selectedProject={{ projectId: 'p', displayName: 'app', fullPath: '/w/app' }} />
      </UiPreferencesProvider>,
    );

    const rows = [...container.querySelectorAll('[data-slot="turn-file-path"]')].map((row) => row.textContent);
    expect(rows).toEqual(['src/chat/Turn.tsx', 'docs/LAYOUT.md', 'README.md']);
    expect(container.querySelector('[data-slot="turn-file"]')?.getAttribute('title')).toBe('/home/me/code/app-wip/src/chat/Turn.tsx');
    expect(container.querySelector('[data-slot="turn-files-header"] [data-slot="diff-added"]')?.textContent).toBe('+6');
    expect(container.querySelector('[data-slot="turn-files-header"] [data-slot="diff-removed"]')?.textContent).toBe('-3');
  });
});

describe('your bubble', () => {
  // jsdom has no PointerEvent, so the pointer type is set on a plain event.
  const pointerDown = (element: Element, pointerType: string) => {
    const event = new MouseEvent('pointerdown', { bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    element.dispatchEvent(event);
  };
  const renderBubble = () => render(
    <UiPreferencesProvider>
      <MessageComponent message={turn[0]} prevMessage={null} createDiff={createDiff} provider="claude" />
    </UiPreferencesProvider>,
  );

  it('shows its meta row on a tap on a touch screen, and hides it on the next', () => {
    const { container } = renderBubble();
    const bubble = container.querySelector<HTMLElement>('[data-slot="message-bubble"]')!;

    expect(bubble.dataset.meta).toBe('closed');
    pointerDown(bubble, 'touch');
    fireEvent.click(bubble);
    expect(bubble.dataset.meta).toBe('open');
    pointerDown(bubble, 'touch');
    fireEvent.click(bubble);
    expect(bubble.dataset.meta).toBe('closed');
  });

  it('leaves a mouse click to hover, and a tap on a control to the control', () => {
    const { container } = renderBubble();
    const bubble = container.querySelector<HTMLElement>('[data-slot="message-bubble"]')!;

    pointerDown(bubble, 'mouse');
    fireEvent.click(bubble);
    expect(bubble.dataset.meta).toBe('closed');

    const copy = container.querySelector<HTMLElement>('[data-slot="copy-message"]')!;
    pointerDown(copy, 'touch');
    fireEvent.click(copy);
    expect(bubble.dataset.meta).toBe('closed');
  });
});
