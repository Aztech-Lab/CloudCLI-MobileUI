import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';

import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import { usePressAndHold } from '@/modules/chat/hooks/usePressAndHold';

/** A page that takes the hold menu's place (Send later's times); `done` closes the menu. */
export type SendKeyMenuPage = (page: { openedAt: number; done: () => void }) => ReactNode;

/** The page a row opened, with the moment it opened (read in the tap, not while rendering). */
export type OpenSendKeyMenuPage = { render: SendKeyMenuPage; openedAt: number };

/**
 * [local] The send key's hold menu (docs/fork/COMPOSER_LAYOUT.md): a tap on the key sends,
 * exactly as Enter does (it submits the composer's form); a long-press or a right-click
 * opens the menu above it. Returns the key's ref and press handlers, and the menu's state.
 */
export function useSendKeyMenu() {
  const [isOpen, setIsOpen] = useState(false);
  const [page, setPage] = useState<OpenSendKeyMenuPage | null>(null);
  const close = useCallback(() => {
    setIsOpen(false);
    setPage(null);
  }, []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close);
  const press = usePressAndHold({
    onTap: () => triggerRef.current!.form!.requestSubmit(),
    onHold: () => {
      updateAnchor();
      setIsOpen(true);
    },
  });
  const showPage = useCallback((render: SendKeyMenuPage) => setPage({ render, openedAt: Date.now() }), []);
  return { triggerRef, menuRef, anchor, isOpen, press, page, close, showPage };
}
