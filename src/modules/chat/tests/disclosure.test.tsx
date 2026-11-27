import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { TranscriptSessionContext, useDisclosure } from '@/modules/chat/context/TranscriptSessionContext';

/**
 * A card the reader opened stays open when its row unmounts far from the
 * viewport and mounts again; a new session starts every card closed.
 */

afterEach(cleanup);

function Card({ id }: { id: string }) {
  const [open, setOpen] = useDisclosure(`agent:${id}`);
  return <button type="button" onClick={() => setOpen((previous) => !previous)}>{open ? 'open' : 'closed'}</button>;
}

const transcript = (disclosures: Map<string, boolean>, mounted: boolean) => (
  <TranscriptSessionContext.Provider value={{ sessionId: 's1', disclosures }}>
    {mounted && <Card id="toolu_1" />}
  </TranscriptSessionContext.Provider>
);

it('keeps a card open across an unmount and remount', () => {
  const disclosures = new Map<string, boolean>();
  const view = render(transcript(disclosures, true));
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByRole('button').textContent).toBe('open');

  act(() => { view.rerender(transcript(disclosures, false)); });
  act(() => { view.rerender(transcript(disclosures, true)); });
  expect(screen.getByRole('button').textContent).toBe('open');
});

it('starts closed in a new session', () => {
  const view = render(transcript(new Map(), true));
  fireEvent.click(screen.getByRole('button'));
  act(() => { view.rerender(transcript(new Map(), false)); });
  act(() => { view.rerender(transcript(new Map(), true)); });
  expect(screen.getByRole('button').textContent).toBe('closed');
});
