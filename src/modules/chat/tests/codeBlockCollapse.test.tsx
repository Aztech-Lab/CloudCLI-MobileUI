import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TranscriptRenderContext } from '@/modules/chat/context/TranscriptRenderContext';
import { TranscriptSessionContext } from '@/modules/chat/context/TranscriptSessionContext';
import { Markdown } from '@/modules/chat/transcript/Markdown';
import {
  CODE_COLLAPSE_MIN_LINES,
  CODE_COLLAPSED_LINES,
  codeDisclosureKey,
  collapsedPreview,
} from '@/modules/chat/utils/codeBlockCollapse';

/**
 * Long code blocks open collapsed: the first 20 lines, fading out, and an Expand control.
 * An expanded block stays expanded when its row remounts, and an export renders it whole.
 */

vi.mock('@/modules/command-palette', () => ({
  usePaletteOps: () => ({ openFileInEditor: vi.fn(), openDirectory: vi.fn() }),
}));

afterEach(cleanup);

const code = (lines: number) => Array.from({ length: lines }, (_, index) => `line ${index + 1}`).join('\n');
const fenced = (lines: number) => `\`\`\`ts\n${code(lines)}\n\`\`\``;

describe('collapsedPreview', () => {
  it('collapses blocks longer than the threshold to their first lines', () => {
    expect(collapsedPreview(code(CODE_COLLAPSE_MIN_LINES))).toBeNull();
    expect(collapsedPreview(code(CODE_COLLAPSE_MIN_LINES + 1))?.split('\n')).toHaveLength(CODE_COLLAPSED_LINES);
    expect(collapsedPreview(code(140))?.split('\n').at(-1)).toBe(`line ${CODE_COLLAPSED_LINES}`);
  });

  it('keys a block by its text', () => {
    expect(codeDisclosureKey(code(40))).toBe(codeDisclosureKey(code(40)));
    expect(codeDisclosureKey(code(40))).not.toBe(codeDisclosureKey(code(41)));
    expect(codeDisclosureKey('a')).toMatch(/^code:[0-9a-z]+:1$/);
  });
});

describe('code block in the transcript', () => {
  const transcript = (disclosures: Map<string, boolean>, mounted = true, lines = 140) => (
    <TranscriptSessionContext.Provider value={{ sessionId: 's1', disclosures }}>
      {mounted && <Markdown>{fenced(lines)}</Markdown>}
    </TranscriptSessionContext.Provider>
  );

  it('shows the first lines and an Expand control, then the whole block, kept across a remount', () => {
    const disclosures = new Map<string, boolean>();
    const view = render(transcript(disclosures));
    const body = () => view.container.querySelector('[data-slot="code-block-body"]')!;
    expect(body().textContent).toContain(`line ${CODE_COLLAPSED_LINES}`);
    expect(body().textContent).not.toContain(`line ${CODE_COLLAPSED_LINES + 1}`);
    expect(body().getAttribute('data-state')).toBe('collapsed');

    fireEvent.click(view.getByRole('button', { name: 'codeBlock.expand' }));
    expect(body().textContent).toContain('line 140');
    expect(view.queryByRole('button', { name: 'codeBlock.expand' })).toBeNull();

    act(() => { view.rerender(transcript(disclosures, false)); });
    act(() => { view.rerender(transcript(disclosures, true)); });
    expect(body().textContent).toContain('line 140');
  });

  it('leaves short blocks whole', () => {
    const view = render(transcript(new Map(), true, CODE_COLLAPSE_MIN_LINES));
    expect(view.container.querySelector('[data-slot="code-block-body"]')!.textContent).toContain(`line ${CODE_COLLAPSE_MIN_LINES}`);
    expect(view.queryByRole('button', { name: 'codeBlock.expand' })).toBeNull();
  });

  it('renders long blocks whole in an export', () => {
    const view = render(
      <TranscriptRenderContext.Provider value={{ isExporting: true }}>
        <Markdown>{fenced(140)}</Markdown>
      </TranscriptRenderContext.Provider>,
    );
    expect(view.container.querySelector('[data-slot="code-block-body"]')!.textContent).toContain('line 140');
    expect(view.queryByRole('button', { name: 'codeBlock.expand' })).toBeNull();
  });
});
