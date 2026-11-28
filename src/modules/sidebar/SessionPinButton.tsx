import { Loader2, Pin } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '@/shared/utils';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';

/**
 * Shared by Projects rows, Conversations controls and sidebar conversation search results.
 * `quietOnTouch`: on a touch screen, an unpinned session's pin is left out, so the row's
 * title gets the width; a pinned one always shows, as the state it is.
 */
export default function SessionPinButton({ sessionId, sessionName, t, quietOnTouch = false }: {
  sessionId: string;
  sessionName: string;
  t: TFunction;
  quietOnTouch?: boolean;
}) {
  const pins = useSessionPins();
  if (!pins) return null;
  const isPinned = pins.pinnedIds.has(sessionId);
  const label = isPinned ? t('pinned.unpin', 'Unpin session') : t('pinned.pin', 'Pin session');
  const isPending = pins.pendingSessionId === sessionId;
  return (
    <button
      type="button"
      className={cn(
        'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
        isPinned ? 'text-primary' : 'text-muted-foreground/50 hover:text-foreground',
        quietOnTouch && !isPinned && 'touch:hidden',
      )}
      title={label}
      aria-label={`${label}: ${sessionName}`}
      aria-pressed={isPinned}
      data-slot="session-pin"
      disabled={!pins.ready || pins.pendingSessionId !== null}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        void pins.setPinned(sessionId, !isPinned);
      }}
    >
      {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : (
        <Pin className={cn('h-3.5 w-3.5', isPinned && 'fill-primary/15')} />
      )}
    </button>
  );
}
