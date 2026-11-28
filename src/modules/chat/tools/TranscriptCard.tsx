import { Children, createContext, useContext, type HTMLAttributes, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import { cn } from '@/shared/utils';

/**
 * Where a card sits, which decides its frame (docs/fork/TRANSCRIPT.md, "Cards"):
 *
 * - `card`: in the transcript — a framed card exactly as wide as the prose column;
 * - `inset`: in another card's body — a smaller framed box;
 * - `row`: one of a tool group's rows — no frame of its own: the group's hairlines
 *   divide the rows, and the row container owns the horizontal padding.
 *
 * The placement travels by context, so a tool renderer (BashCommandDisplay) draws
 * the right frame wherever the transcript puts it, without being told.
 */
export type CardPlacement = 'card' | 'inset' | 'row';

const CardPlacementContext = createContext<CardPlacement>('card');

/** The placement of the card being rendered; `card` at the transcript's top level. */
export function useCardPlacement(): CardPlacement {
  return useContext(CardPlacementContext);
}

const FRAME: Record<CardPlacement, string> = {
  card: 'overflow-hidden rounded-lg border border-border/60 bg-muted/40',
  inset: 'overflow-hidden rounded-md border border-border/40 bg-muted/30',
  row: '',
};

/** Horizontal padding of a card's header and body: a row's container pads it instead. */
const PAD_X: Record<CardPlacement, string> = { card: 'px-2.5', inset: 'px-2.5', row: 'px-0' };

/** The horizontal padding class for content drawn edge to edge inside the current card. */
export function useCardPaddingX(): string {
  return PAD_X[useCardPlacement()];
}

/**
 * The frame of every expandable transcript item: agent, workflow, tool group and
 * shell command. `overflow: hidden` clips the header's and body's square corners and
 * their press wash to the card's radius, so the shape never changes as it opens.
 */
export function TranscriptCard({ tone, className, children, ...props }: HTMLAttributes<HTMLDivElement> & { tone?: 'error' }) {
  const placement = useCardPlacement();
  return (
    <div
      data-slot="transcript-card"
      data-placement={placement}
      data-tone={tone}
      className={cn(FRAME[placement], tone === 'error' && 'border-red-500/30', className)}
      {...props}
    >
      {children}
    </div>
  );
}

type TranscriptCardHeaderProps = {
  open: boolean;
  onToggle: () => void;
  /** A 14px glyph: the item's kind. */
  icon: ReactNode;
  label: ReactNode;
  /** One line, truncated: beside the label from 640px, on its own second line below. */
  description?: ReactNode;
  /** At the right of the first line. */
  status?: ReactNode;
  /** Controls beside the toggle (a stop button): never inside it, a button cannot hold a button. */
  actions?: ReactNode;
};

/**
 * The card's toggle row: chevron · icon · label · description · status, then the
 * actions. On a phone the description takes a second line, indented to the label,
 * so the label and the status keep the first line to themselves.
 */
export function TranscriptCardHeader({ open, onToggle, icon, label, description, status, actions }: TranscriptCardHeaderProps) {
  const padX = useCardPaddingX();
  return (
    <div data-slot="transcript-card-header" className="flex items-start">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          'flex min-w-0 flex-1 select-none flex-wrap items-center gap-x-1.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground sm:flex-nowrap',
          padX,
        )}
      >
        <ChevronRight
          data-slot="transcript-card-chevron"
          aria-hidden
          className={cn('h-3.5 w-3.5 flex-shrink-0 transition-transform duration-200 ease-out', open && 'rotate-90')}
        />
        <span data-slot="transcript-card-icon" className="flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center">{icon}</span>
        <span data-slot="transcript-card-label" className="min-w-0 flex-1 truncate font-medium leading-6 text-foreground sm:flex-initial">
          {label}
        </span>
        {description && (
          <span
            data-slot="transcript-card-description"
            className="order-last min-w-0 basis-full truncate pl-10 leading-5 sm:order-none sm:basis-auto sm:flex-1 sm:pl-0 sm:leading-6"
          >
            {description}
          </span>
        )}
        {status && (
          <span data-slot="transcript-card-status" className="ml-auto flex h-6 flex-shrink-0 items-center gap-1 pl-1 text-[11px]">
            {status}
          </span>
        )}
      </button>
      {actions && <div className="flex flex-shrink-0 items-center py-1.5 pr-1.5">{actions}</div>}
    </div>
  );
}

/**
 * The opened part, below a hairline. It grows from nothing as it mounts
 * (`transcript-card-reveal`, index.css), the same grid-rows reveal as the thinking
 * row, so no frame shows the space without its content. Cards inside it are insets.
 */
export function TranscriptCardBody({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div data-slot="transcript-card-body" className="transcript-card-reveal border-t border-border/50">
      <div className="min-h-0 overflow-hidden">
        <CardPlacementContext.Provider value="inset">
          <div className={className}>{children}</div>
        </CardPlacementContext.Provider>
      </div>
    </div>
  );
}

/** A tool group's children: rows of one card, divided by hairlines, not cards of their own. */
export function TranscriptCardRows({ children }: { children: ReactNode }) {
  return (
    <CardPlacementContext.Provider value="row">
      <div data-slot="transcript-card-rows" className="divide-y divide-border/50">
        {Children.map(children, (child) => (
          <div className="px-2.5 py-1">{child}</div>
        ))}
      </div>
    </CardPlacementContext.Provider>
  );
}

type TranscriptCardInsetProps = {
  /** The small uppercase caption: TASK, RESULT, PHASES… */
  label?: ReactNode;
  /** `details` makes the caption the toggle; `open` is then its initial state. */
  as?: 'div' | 'details';
  open?: boolean;
  className?: string;
  children?: ReactNode;
};

const INSET_LABEL = 'text-[10px] uppercase tracking-wide text-muted-foreground/60';

/** A box inside a card's body (task, result, phases, script). */
export function TranscriptCardInset({ label, as = 'div', open, className, children }: TranscriptCardInsetProps) {
  const frame = cn('rounded-md border border-border/40 bg-muted/40 p-2', className);
  if (as === 'details') {
    return (
      <details data-slot="transcript-card-inset" open={open} className={frame}>
        <summary data-slot="transcript-card-inset-label" className={cn('cursor-pointer', INSET_LABEL)}>{label}</summary>
        {children}
      </details>
    );
  }
  return (
    <div data-slot="transcript-card-inset" className={frame}>
      {label && <div data-slot="transcript-card-inset-label" className={cn('mb-1', INSET_LABEL)}>{label}</div>}
      {children}
    </div>
  );
}
