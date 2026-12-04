import { memo, useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { usePlanUsage } from '@/modules/chat/hooks/usePlanUsage';
import { msUntilPillChanges, planUsagePill, type PlanUsageLevel, type PlanUsageProvider } from '@/modules/chat/utils/planUsage';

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
 * and when it resets (`38% · 2h14m`), in the accent above 80%, over a battery-style fill of
 * the used share. Nothing while
 * the value is unknown or stale. It re-renders when its text next changes,
 * never on a polling beat. A readout, not a control: it has no tap action.
 */
function PlanUsagePill({ provider }: PlanUsagePillProps) {
  const { t } = useTranslation('chat');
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

  const label = t('composer.planUsage.label', { percent: view.percent, countdown: view.countdown });

  // The model pill's box (ComposerModelMenu), so the three pills read as one set.
  return (
    <span
      data-slot="composer-plan-usage-pill"
      data-level={view.level}
      title={label}
      // [local] A battery: the theme fills the used share from the left (docs/fork/CONTEXT_METER.md).
      style={{ '--plan-usage-fill': `${view.percent}%` } as CSSProperties}
      className={cn(
        'flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-border/60 bg-muted/40 px-2 text-xs font-medium tabular-nums',
        LEVEL_CLASS[view.level],
      )}
    >
      <span className="sr-only">{label}</span>
      <span data-slot="plan-usage" aria-hidden="true">{view.text}</span>
    </span>
  );
}

/** Memoized: the composer re-renders on every keystroke; the pill changes only with a frame or its own minute. */
export default memo(PlanUsagePill);
