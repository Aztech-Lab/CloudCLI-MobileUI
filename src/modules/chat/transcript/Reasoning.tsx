import * as React from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/shared/ui';
import { useDisclosure } from '@/modules/chat/context/TranscriptSessionContext';

/* ─── Context ────────────────────────────────────────────────────── */

type ReasoningContextValue = {
  isStreaming: boolean;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  duration: number | undefined;
};

const ReasoningContext = React.createContext<ReasoningContextValue | null>(null);

const useReasoning = () => {
  const context = React.useContext(ReasoningContext);
  if (!context) {
    throw new Error('Reasoning components must be used within Reasoning');
  }
  return context;
};

/* ─── Reasoning (root) ───────────────────────────────────────────── */

const AUTO_CLOSE_DELAY = 1000;
const MS_IN_S = 1000;

export type ReasoningProps = {
  isStreaming?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  /**
   * [local] Live default open state (the "auto-expand thinking" preference):
   * the block follows it until the user opens or closes this block by hand.
   */
  autoOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  duration?: number;
  /** Names this block in the transcript, so it stays open across a remount (useDisclosure). */
  disclosureKey?: string;
} & React.HTMLAttributes<HTMLDivElement>;

/** Discloses an assistant turn's reasoning text; used by MessageComponent. */
export const Reasoning = React.memo<ReasoningProps>(
  ({
    className,
    isStreaming = false,
    open: controlledOpen,
    defaultOpen,
    autoOpen,
    onOpenChange,
    duration: durationProp,
    disclosureKey,
    children,
    ...props
  }) => {
    const resolvedDefaultOpen = defaultOpen ?? isStreaming;
    const isExplicitlyClosed = defaultOpen === false;

    // Controllable open state
    const [internalOpen, setInternalOpen] = useDisclosure(disclosureKey, resolvedDefaultOpen);
    // [local] Follow autoOpen until the user toggles this block themselves. Remembered
    // beside the open state, so a remounted block the user closed stays closed.
    const [userToggled, setUserToggled] = useDisclosure(
      disclosureKey === undefined ? undefined : `${disclosureKey}:toggled`,
      false,
    );
    const isControlled = controlledOpen !== undefined;
    const followsAutoOpen = autoOpen !== undefined && !userToggled;
    const isOpen = isControlled ? controlledOpen : followsAutoOpen ? autoOpen : internalOpen;
    const setIsOpen = React.useCallback(
      (next: boolean) => {
        if (!isControlled) setInternalOpen(next);
        onOpenChange?.(next);
      },
      [isControlled, onOpenChange, setInternalOpen]
    );
    // [local] A click on the trigger takes the block off autoOpen.
    const handleUserOpenChange = React.useCallback(
      (next: boolean) => {
        setUserToggled(true);
        setIsOpen(next);
      },
      [setIsOpen, setUserToggled]
    );

    // Duration tracking
    const [duration, setDuration] = React.useState<number | undefined>(durationProp);
    const hasEverStreamedRef = React.useRef(isStreaming);
    const [hasAutoClosed, setHasAutoClosed] = React.useState(false);
    const startTimeRef = React.useRef<number | null>(null);

    // A new external duration replaces the measured one, adjusted during render.
    const [appliedDurationProp, setAppliedDurationProp] = React.useState(durationProp);
    if (durationProp !== appliedDurationProp) {
      setAppliedDurationProp(durationProp);
      if (durationProp !== undefined) setDuration(durationProp);
    }

    // Track streaming start/end for duration
    React.useEffect(() => {
      if (isStreaming) {
        hasEverStreamedRef.current = true;
        if (startTimeRef.current === null) {
          startTimeRef.current = Date.now();
        }
      } else if (startTimeRef.current !== null) {
        setDuration(Math.ceil((Date.now() - startTimeRef.current) / MS_IN_S));
        startTimeRef.current = null;
      }
    }, [isStreaming]);

    // Auto-open when streaming starts
    React.useEffect(() => {
      if (isStreaming && !isOpen && !isExplicitlyClosed) {
        setIsOpen(true);
      }
    }, [isStreaming, isOpen, setIsOpen, isExplicitlyClosed]);

    // Auto-close after streaming ends
    React.useEffect(() => {
      if (hasEverStreamedRef.current && !isStreaming && isOpen && !hasAutoClosed) {
        const timer = setTimeout(() => {
          setIsOpen(false);
          setHasAutoClosed(true);
        }, AUTO_CLOSE_DELAY);
        return () => clearTimeout(timer);
      }
    }, [isStreaming, isOpen, setIsOpen, hasAutoClosed]);

    const contextValue = React.useMemo(
      () => ({ duration, isOpen, isStreaming, setIsOpen }),
      [duration, isOpen, isStreaming, setIsOpen]
    );

    return (
      <ReasoningContext.Provider value={contextValue}>
        <Collapsible
          open={isOpen}
          onOpenChange={handleUserOpenChange}
          className={cn('not-prose', className)}
          {...props}
        >
          {children}
        </Collapsible>
      </ReasoningContext.Provider>
    );
  }
);
Reasoning.displayName = 'Reasoning';

/* ─── ReasoningTrigger ───────────────────────────────────────────── */

export type ReasoningTriggerProps = {
  /** The thinking's first line, shown beside the label while the body is closed. */
  summary?: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>;

/**
 * Toggle of Reasoning, used by MessageComponent: one line, as in the CLI —
 * "Thought 14s" and, while closed, the summary's first line — so a turn's
 * thinking reads at a glance and opens to the whole of it on a tap.
 */
export const ReasoningTrigger = React.memo<ReasoningTriggerProps>(
  ({ className, summary, ...props }) => {
    const { t } = useTranslation('chat');
    const { isStreaming, isOpen, duration } = useReasoning();

    return (
      <CollapsibleTrigger
        className={cn(
          'reasoning-trigger flex w-full min-w-0 items-baseline gap-2 text-left text-sm text-muted-foreground transition-colors hover:text-foreground',
          className
        )}
        {...props}
      >
        <span className="reasoning-label flex-shrink-0">
          {isStreaming ? t('reasoning.thinking', 'Thinking') : t('reasoning.thought', 'Thought')}
          {duration !== undefined && <span className="reasoning-seconds"> {duration}s</span>}
        </span>
        {/* Hidden, not removed, while open: the row keeps its height and the chevron its place */}
        {summary && (
          <span className={cn('reasoning-summary min-w-0 flex-1 truncate', isOpen && 'invisible')} aria-hidden={isOpen}>
            {summary}
          </span>
        )}
        <ChevronRightIcon
          className={cn('ml-auto h-3.5 w-3.5 flex-shrink-0 self-center transition-transform', isOpen && 'rotate-90')}
        />
      </CollapsibleTrigger>
    );
  }
);
ReasoningTrigger.displayName = 'ReasoningTrigger';

/* ─── ReasoningContent ───────────────────────────────────────────── */

export type ReasoningContentProps = {
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>;

/** Body of Reasoning, used by MessageComponent. */
export const ReasoningContent = React.memo<ReasoningContentProps>(
  ({ className, children, ...props }) => (
    <CollapsibleContent
      className={cn('reasoning-content mt-4 text-sm text-muted-foreground', className)}
      {...props}
    >
      {children}
    </CollapsibleContent>
  )
);
ReasoningContent.displayName = 'ReasoningContent';
