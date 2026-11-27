import { expect, it } from 'vitest';

import { restoreAnchor } from '@/modules/chat/utils/scrollAnchor';
import type { ScrollRestoreState } from '@/modules/chat/utils/scrollAnchor';

/**
 * Restoring the reader's place by the message at the top of the pane: the same
 * offset for a message that starts on screen, the same share read for one the
 * reader is partway through — which matters once a row reflows to a new width.
 */

const box = (top: number, height: number) => ({ top, height, bottom: top + height }) as DOMRect;

function pane(scrollTop: number) {
  return { scrollTop, getBoundingClientRect: () => box(100, 600) } as unknown as HTMLDivElement;
}
function row(top: number, height: number, isConnected = true) {
  return { isConnected, getBoundingClientRect: () => box(top, height) } as unknown as HTMLElement;
}
const captured = (anchor: HTMLElement, anchorOffset: number, anchorHeight: number): ScrollRestoreState =>
  ({ height: 0, top: 0, anchor, anchorOffset, anchorHeight });

it('keeps the share of a long message the reader was partway through', () => {
  // Half of a 600px message was above the pane's edge; reflowed wider it is 400px tall
  // and now starts 250px above the pane (top 100 - 250 = -150 in page terms).
  const container = pane(1000);
  expect(restoreAnchor(container, captured(row(-150, 400), -300, 600))).toBe(true);
  // Half of 400px should be above the edge: the row's top belongs at 100 - 200 = -100.
  expect(container.scrollTop).toBe(1000 - 50);
});

it('keeps the offset of a message that starts on screen', () => {
  const container = pane(500);
  expect(restoreAnchor(container, captured(row(180, 90), 40, 120))).toBe(true);
  expect(container.scrollTop).toBe(500 + 40);
});

it('reports a message that is gone', () => {
  const container = pane(500);
  expect(restoreAnchor(container, captured(row(0, 10, false), -5, 10))).toBe(false);
  expect(container.scrollTop).toBe(500);
});
