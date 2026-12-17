import { memo, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { readContextUsage, type ContextLevel } from '@/modules/chat/utils/contextUsage';
import { formatTokenCount } from '@/modules/chat/utils/liveMetrics';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

type ContextMeterProps = {
  /** The viewed session's token budget (useChatSessionState), as the server sent it. */
  budget: unknown;
};

const SIZE = 28;
const STROKE = 2.5;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const ARC_CLASS: Record<ContextLevel, string> = {
  normal: 'stroke-foreground/70',
  high: 'stroke-primary',
};

/** Open state that closes on a tap outside the meter or on Escape. */
function useDismissible() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const closeOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);
  return { open, toggle: () => setOpen((wasOpen) => !wasOpen), rootRef };
}

/**
 * [local] Rendered by ChatMessagesPane at the top right of the transcript: how full the viewed
 * session's context window is, as a ring with the percent in its centre; a tap shows what fills
 * it (docs/fork/CONTEXT_METER.md). Nothing while there is no reading.
 */
export const ContextMeter = memo(({ budget }: ContextMeterProps) => {
  const { t } = useTranslation('chat');
  const panelId = useId();
  const { open, toggle, rootRef } = useDismissible();
  const view = readContextUsage(budget);
  if (!view) {
    return null;
  }
  const label = t('contextMeter.label', { percent: view.percent });

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        data-slot="context-meter"
        data-level={view.level}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={label}
        title={label}
        onClick={toggle}
        className="relative flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <svg data-slot="context-meter-ring" aria-hidden="true" width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} className="-rotate-90">
          <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" strokeWidth={STROKE} className="stroke-border" />
          <circle
            data-slot="context-meter-arc"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={`${(CIRCUMFERENCE * view.percent) / 100} ${CIRCUMFERENCE}`}
            className={cn('transition-[stroke-dasharray] duration-500 ease-out motion-reduce:transition-none', ARC_CLASS[view.level])}
          />
        </svg>
        <span aria-hidden="true" data-slot="context-meter-percent" className="absolute inset-0 flex items-center justify-center text-[9.5px] font-medium tabular-nums">
          {view.percent}
        </span>
      </button>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label={label}
          data-slot="context-meter-panel"
          data-surface="readout-panel"
          className="absolute right-0 top-full z-50 mt-2 w-56 rounded-xl border border-border bg-popover p-3 text-xs text-popover-foreground shadow-xl"
        >
          <ContinuousCorners />
          <p data-slot="context-meter-heading" className="font-medium text-foreground">
            {t('contextMeter.heading', { percent: view.percent })}
          </p>
          <p className="mt-1.5 tabular-nums text-foreground">
            {t('contextMeter.usedOfTotal', { used: formatTokenCount(view.used), total: formatTokenCount(view.total) })}
            <span className="ml-2 text-muted-foreground">{t('contextMeter.left', { left: formatTokenCount(view.left) })}</span>
          </p>
          {/* [local] 100% is where the CLI compacts, which can sit well inside the model's window. */}
          {view.compaction && (
            <p data-slot="context-meter-compaction" className="mt-1 tabular-nums text-muted-foreground">
              {t('contextMeter.compactsAt', {
                at: formatTokenCount(view.compaction.at),
                window: formatTokenCount(view.compaction.window),
              })}
            </p>
          )}
          {view.parts.length > 0 && (
            <dl className="mt-2 space-y-1 border-t border-border pt-2">
              {view.parts.map((part) => (
                <div key={part.key} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t(`contextMeter.parts.${part.key}`)}</dt>
                  <dd className="tabular-nums text-foreground">{formatTokenCount(part.tokens)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  );
});
ContextMeter.displayName = 'ContextMeter';
