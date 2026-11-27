import { createContext, useCallback, useContext, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

/**
 * The transcript being rendered: its app session id and which of its cards
 * the reader has opened.
 *
 * A workflow card fetches an agent's timeline on demand, and that request is
 * addressed by session. The card is rendered several components deep — a
 * message row, or a tool group inside one — and none of those know which
 * session they draw; ChatInterface provides it once, beside the markdown
 * workspace. Null outside a session (an exported document, a bare render),
 * where there is nothing to fetch from.
 *
 * `disclosures` keeps each card's open state outside the card, keyed by its
 * tool call or message: rows far from the viewport unmount their content
 * (LazyMessageRow), and a card remounting closed would both lose what the
 * reader opened and shrink under their reading position — a jump in Safari.
 * One map per session; absent where nothing outlives a render.
 */
export const TranscriptSessionContext = createContext<{
  sessionId: string | null;
  disclosures?: Map<string, boolean>;
}>({ sessionId: null });

/** The app session id the transcript belongs to, or null outside a session. */
export function useTranscriptSessionId(): string | null {
  return useContext(TranscriptSessionContext).sessionId;
}

/**
 * [local] useState for a card's open state that survives the card unmounting and
 * remounting in the same transcript. `key` names the card (its tool call or
 * message); without one it is plain local state.
 */
export function useDisclosure(key: string | undefined, initialOpen = false): [boolean, Dispatch<SetStateAction<boolean>>] {
  const { disclosures } = useContext(TranscriptSessionContext);
  const [open, setOpenState] = useState<boolean>(() => (key ? disclosures?.get(key) : undefined) ?? initialOpen);
  const setOpen = useCallback<Dispatch<SetStateAction<boolean>>>((next) => {
    setOpenState((previous) => {
      const value = typeof next === 'function' ? next(previous) : next;
      if (key) disclosures?.set(key, value);
      return value;
    });
  }, [disclosures, key]);
  return [open, setOpen];
}
