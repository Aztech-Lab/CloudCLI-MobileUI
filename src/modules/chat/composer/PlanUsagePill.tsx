import { memo, useCallback, useEffect, useId, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import { useComposerCompact } from '@/modules/chat/composer/composerFit';
import { usePlanUsage } from '@/modules/chat/hooks/usePlanUsage';
import { msUntilPillChanges, planUsagePill, type PlanUsageLevel, type PlanUsageProvider } from '@/modules/chat/utils/planUsage';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

const LEVEL_CLASS: Record<PlanUsageLevel, string> = {
  normal: 'text-muted-foreground',
  high: 'text-primary',
};

type PlanUsagePillProps = {
  /** Whose plan: the session's provider (Claude's claude.ai plan, Codex's ChatGPT plan). */
  provider: PlanUsageProvider;
};

/**
 * Rendered by chat's ChatComposer for Claude and Codex, beside the model and
 * mode pills: how much of the session provider's 5-hour plan window is used
 * and when it resets (`38% · 2h14m`), in the accent above 80%, with a fill of the used
 * share (the night family draws it as a ring). Nothing while
 * the value is unknown or stale. It re-renders when its text next changes,
 * never on a polling beat.
 *
 * [local] In a compact toolbar (composerFit.ts) it reads the percent alone
 * (`38%`): the fill already shows how full the window is, and the countdown
 * would crowd the model and mode names into ellipses. A tap
 * opens a small panel with the percent, the countdown and the reset's clock
 * time, at every width (docs/fork/PLAN_USAGE.md).
 */
function PlanUsagePill({ provider }: PlanUsagePillProps) {
  const { usage, receivedAt } = usePlanUsage(provider);
  const [tickedAt, setTickedAt] = useState(Date.now);
  // The present: the last tick, or the frame's arrival when that is later.
  const now = Math.max(tickedAt, receivedAt);

  useEffect(() => {
    const wait = msUntilPillChanges(usage, now);
    if (wait === null) {
      return undefined;
    }
    const timer = window.setTimeout(() => setTickedAt(Date.now()), wait);
    return () => window.clearTimeout(timer);
  }, [usage, now]);

  const view = planUsagePill(usage, now);
  if (!view) {
    return null;
  }
  return <PlanUsageReadout view={view} />;
}

function PlanUsageReadout({ view }: { view: NonNullable<ReturnType<typeof planUsagePill>> }) {
  const { t, i18n } = useTranslation('chat');
  const isToolbarCompact = useComposerCompact();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  // The composer's popover anchor: fixed above the pill, so the composer frame cannot clip it.
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(open, close, 240);
  const label = t('composer.planUsage.label', { percent: view.percent, countdown: view.countdown });
  const resetsAt = new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' }).format(view.resetsAt);

  // The model pill's box (ComposerModelMenu) in plain themes; the night family draws a ring instead.
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-slot="composer-plan-usage-pill"
        data-level={view.level}
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        title={label}
        onClick={() => {
          updateAnchor();
          setOpen((wasOpen) => !wasOpen);
        }}
        // [local] The theme fills the used share from the left (docs/fork/CONTEXT_METER.md).
        style={{ '--plan-usage-fill': `${view.percent}%` } as CSSProperties}
        className={cn(
          'flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-border/60 bg-muted/40 px-2 text-xs font-medium tabular-nums',
          LEVEL_CLASS[view.level],
        )}
      >
        {/* Percent and countdown in their own slots, so a theme can set the number inside its ring:
            plan-usage-percent is the ring's box, plan-usage-number the text centred in it. */}
        <span data-slot="plan-usage" aria-hidden="true">
          <span data-slot="plan-usage-percent">
            <span data-slot="plan-usage-number">
              {view.percent}
              <span data-slot="plan-usage-unit">%</span>
            </span>
          </span>
          {!isToolbarCompact && (
            <>
              <span data-slot="plan-usage-separator"> · </span>
              <span data-slot="plan-usage-countdown">{view.countdown}</span>
            </>
          )}
        </span>
      </button>
      {open && anchor && createPortal(
        <div
          ref={menuRef}
          id={panelId}
          role="group"
          aria-label={label}
          data-slot="plan-usage-panel"
          data-surface="readout-panel"
          className="fixed z-[100] w-56 rounded-xl border border-border bg-popover p-3 text-xs text-popover-foreground shadow-xl"
          style={{ right: anchor.right, bottom: anchor.bottom, maxWidth: anchor.maxWidth }}
        >
          <ContinuousCorners />
          <p className="font-medium text-foreground">{t('composer.planUsage.heading')}</p>
          <p className="mt-1.5 tabular-nums text-foreground">{t('composer.planUsage.used', { percent: view.percent })}</p>
          <p className="mt-1 tabular-nums text-foreground">
            {t('composer.planUsage.resets', { countdown: view.countdown })}
            <span className="ml-2 text-muted-foreground">{resetsAt}</span>
          </p>
        </div>,
        document.body,
      )}
    </>
  );
}

/** Memoized: the composer re-renders on every keystroke; the pill changes only with a frame or its own minute. */
export default memo(PlanUsagePill);
