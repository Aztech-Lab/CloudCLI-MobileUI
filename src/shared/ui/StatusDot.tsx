import type { HTMLAttributes } from 'react';

import { cn } from '@/shared/utils';

/**
 * What a pulsing dot says, for a theme to colour by meaning rather than by its Tailwind
 * colour: `alive` (running now), `background` (work going on after the turn), `active`
 * (the current step, a message being steered in).
 */
export type StatusDotTone = 'alive' | 'background' | 'active';

type StatusDotProps = { tone: StatusDotTone } & HTMLAttributes<HTMLSpanElement>;

/**
 * A live status dot. It keeps the stock pulse and the colour its caller gives it; themes
 * key on `data-slot="status-dot"` and `data-tone`, never on `.animate-pulse`, which loading
 * skeletons and busy icons share.
 */
export function StatusDot({ tone, className, ...props }: StatusDotProps) {
  return <span data-slot="status-dot" data-tone={tone} className={cn('animate-pulse rounded-full', className)} {...props} />;
}
