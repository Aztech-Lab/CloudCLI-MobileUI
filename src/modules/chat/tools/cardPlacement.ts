import { createContext, useContext } from 'react';

/**
 * Where a card sits, which decides its frame (docs/fork/TRANSCRIPT.md, "Cards"):
 *
 * - `card`: in the transcript — a framed card exactly as wide as the prose column;
 * - `inset`: in another card's body — a smaller framed box;
 * - `row`: one of an activity's rows — no frame of its own: the activity card's hairlines
 *   divide the rows, and the row container owns the horizontal padding.
 *
 * The placement travels by context, so a tool renderer (BashCommandDisplay) draws
 * the right frame wherever the transcript puts it, without being told.
 */
export type CardPlacement = 'card' | 'inset' | 'row';

export const CardPlacementContext = createContext<CardPlacement>('card');

/** The placement of the card being rendered; `card` at the transcript's top level. */
export function useCardPlacement(): CardPlacement {
  return useContext(CardPlacementContext);
}

/** Horizontal padding of a card's header and body: a row's container pads it instead. */
const PAD_X: Record<CardPlacement, string> = { card: 'px-2.5', inset: 'px-2.5', row: 'px-0' };

/** The horizontal padding class for content drawn edge to edge inside the current card. */
export function useCardPaddingX(): string {
  return PAD_X[useCardPlacement()];
}
