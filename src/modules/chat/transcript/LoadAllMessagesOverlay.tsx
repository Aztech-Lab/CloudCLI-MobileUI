import { useTranslation } from 'react-i18next';
import { ArrowUp, Check, Loader2 } from 'lucide-react';

/** A quiet floating pill in the theme's own surface colours, like the background-tasks strip. */
const PILL = 'flex items-center gap-1.5 rounded-full border border-border bg-card/95 px-3 py-1 text-xs text-muted-foreground shadow-sm backdrop-blur-sm';

const loadAllOverlayAnimationStyle = `
@keyframes loadAllOverlayAutoFade {
  0%, 80% { opacity: 1; }
  100% { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .load-all-overlay-auto-fade {
    animation: none !important;
  }
}
`;

type LoadAllMessagesOverlayProps = {
  showLoadAllOverlay: boolean;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  totalMessages: number;
  onLoadAllMessages: () => void;
};

/**
 * Rendered by chat's ChatMessagesPane to offer loading a long session's full
 * history when only the most recent page has been fetched.
 */
export default function LoadAllMessagesOverlay({
  showLoadAllOverlay,
  isLoadingAllMessages,
  loadAllJustFinished,
  totalMessages,
  onLoadAllMessages,
}: LoadAllMessagesOverlayProps) {
  const { t } = useTranslation('chat');

  if (!showLoadAllOverlay && !isLoadingAllMessages && !loadAllJustFinished) {
    return null;
  }

  return (
    <div
      className={`pointer-events-none sticky top-2 z-20 flex justify-center ${!isLoadingAllMessages ? 'load-all-overlay-auto-fade' : ''}`}
      style={!isLoadingAllMessages ? { animation: 'loadAllOverlayAutoFade 2500ms ease forwards' } : undefined}
    >
      <style>{loadAllOverlayAnimationStyle}</style>
      {loadAllJustFinished ? (
        <div data-slot="load-all-pill" className={PILL}>
          <Check className="h-3 w-3 text-primary" aria-hidden />
          <span>{t('session.messages.allLoaded')}</span>
        </div>
      ) : (
        <button
          type="button"
          data-slot="load-all-pill"
          className={`${PILL} pointer-events-auto hover:text-foreground disabled:cursor-wait`}
          onClick={onLoadAllMessages}
          disabled={isLoadingAllMessages}
        >
          {isLoadingAllMessages
            ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            : <ArrowUp className="h-3 w-3" aria-hidden />}
          <span>
            {isLoadingAllMessages
              ? t('session.messages.loadingAll')
              : <>{t('session.messages.loadAll')} {totalMessages > 0 && `(${totalMessages})`}</>}
          </span>
        </button>
      )}
    </div>
  );
}
