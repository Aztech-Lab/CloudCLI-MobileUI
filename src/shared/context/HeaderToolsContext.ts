import { createContext, useContext } from 'react';

/**
 * [local] The header's session-tools slot (docs/fork/LAYOUT.md, "The model"): the element on the
 * right of the workspace header where the active tab puts the tools that describe its session.
 * The chat portals its context meter and Export there. Null while the active tab has no slot.
 */
export const HeaderToolsContext = createContext<HTMLElement | null>(null);

export const useHeaderToolsSlot = (): HTMLElement | null => useContext(HeaderToolsContext);
