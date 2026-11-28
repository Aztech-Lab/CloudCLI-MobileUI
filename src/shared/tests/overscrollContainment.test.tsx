import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ScrollArea } from '@/shared/ui';

/**
 * [local] In the home-screen app an overscroll must never drag the whole page and show
 * the backdrop (docs/fork/PWA.md): the page does not rubber-band at all, and each pane
 * scroller keeps its overscroll to itself.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const indexCss = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');

/** The declarations of the first rule whose selector list is exactly `selector`. */
const ruleBody = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/,\s*/g, ',\\s*');
  return indexCss.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
};

describe('overscroll containment', () => {
  it('never lets the page itself rubber-band', () => {
    expect(ruleBody('html, body')).toMatch(/overscroll-behavior:\s*none;/);
  });

  it('contains the transcript and terminal panes, whose markup other modules own', () => {
    expect(ruleBody('.chat-messages-pane, .xterm .xterm-viewport')).toMatch(/overscroll-behavior:\s*contain;/);
  });

  it('contains the scroller of every ScrollArea (sidebar list, file tree)', () => {
    const { getByText } = render(<ScrollArea className="flex-1"><p>row</p></ScrollArea>);
    const scroller = getByText('row').parentElement;
    expect(scroller?.className).toContain('overflow-auto');
    expect(scroller?.className).toContain('overscroll-contain');
  });
});
