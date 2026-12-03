import type { ComponentProps, ReactNode, Ref } from 'react';
import { createPortal } from 'react-dom';

import { useSendKeyMenu, type OpenSendKeyMenuPage, type SendKeyMenuPage } from '@/modules/chat/hooks/useSendKeyMenu';
import { ComposerMenuItem, ComposerMenuSurface } from '@/modules/chat/composer/ComposerMenuPrimitives';
import { PromptInputSubmit } from '@/modules/chat/composer/PromptInput';
import type { ComposerMenuAnchor } from '@/shared/types';

/**
 * [local] The pieces of the send key's hold menu (docs/fork/COMPOSER_LAYOUT.md).
 * ComposerSendMenu fills it with the choices for a running turn; a theme's layout adds
 * rows of its own (`sendMenu`), which also make the plain send key hold-able
 * (SendKeyWithMenu).
 */

/** A row a theme puts in the hold menu: an action, or a page that takes the menu's place. */
export type SendKeyMenuEntry = {
  id: string;
  label: string;
  disabled: boolean;
} & ({ onSelect: () => void; page?: never } | { page: SendKeyMenuPage; onSelect?: never });

type SendKeyMenuSurfaceProps = {
  isOpen: boolean;
  anchor: ComposerMenuAnchor | null;
  menuRef: Ref<HTMLDivElement>;
  page: OpenSendKeyMenuPage | null;
  close: () => void;
  ariaLabel: string;
  children: ReactNode;
};

/** The menu, portalled above the key: its rows, or the page one of them opened. */
export function SendKeyMenuSurface({ isOpen, anchor, menuRef, page, close, ariaLabel, children }: SendKeyMenuSurfaceProps) {
  if (!isOpen || !anchor) return null;
  return createPortal(
    <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={ariaLabel}>
      {page ? page.render({ openedAt: page.openedAt, done: close }) : children}
    </ComposerMenuSurface>,
    document.body,
  );
}

type SendKeyMenuEntriesProps = {
  entries: readonly SendKeyMenuEntry[];
  close: () => void;
  showPage: (render: SendKeyMenuPage) => void;
};

/** The theme's rows: an action closes the menu and runs; a page replaces the rows. */
export function SendKeyMenuEntries({ entries, close, showPage }: SendKeyMenuEntriesProps) {
  return entries.map((entry) => (
    <ComposerMenuItem
      key={entry.id}
      role="menuitem"
      isSelected={false}
      disabled={entry.disabled}
      label={entry.page ? `${entry.label}…` : entry.label}
      onSelect={() => {
        if (entry.page) {
          showPage(entry.page);
          return;
        }
        close();
        entry.onSelect();
      }}
    />
  ));
}

type SendKeyWithMenuProps = Omit<ComponentProps<typeof PromptInputSubmit>, 'type' | 'onClick'> & {
  entries: readonly SendKeyMenuEntry[];
  menuLabel: string;
};

/**
 * The plain send key, hold-able because the theme put rows in its menu. ChatComposer
 * draws it only while the key would send (idle, with something to send); it looks
 * and taps exactly like PromptInputSubmit, whose submit it does by the form's
 * requestSubmit, as ComposerSendMenu's key does.
 */
export function SendKeyWithMenu({ entries, menuLabel, className, ...submitProps }: SendKeyWithMenuProps) {
  const { triggerRef, menuRef, anchor, isOpen, press, page, close, showPage } = useSendKeyMenu();
  return (
    <>
      <PromptInputSubmit
        ref={triggerRef}
        type="button"
        {...press}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className={`select-none [-webkit-touch-callout:none] ${className ?? ''}`}
        {...submitProps}
      />
      <SendKeyMenuSurface isOpen={isOpen} anchor={anchor} menuRef={menuRef} page={page} close={close} ariaLabel={menuLabel}>
        <SendKeyMenuEntries entries={entries} close={close} showPage={showPage} />
      </SendKeyMenuSurface>
    </>
  );
}
