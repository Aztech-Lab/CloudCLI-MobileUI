import * as React from 'react';

import { cn } from '@/shared/utils';

type ShimmerProps = {
  children: string;
  className?: string;
  as?: React.ElementType;
};

/**
 * Muted text with a bright band sweeping across it. Used by the chat module for streaming
 * placeholder text and by the shared Reasoning primitive.
 *
 * The sweep runs on the compositor (index.css, "Shimmer"): a wide masked band slides across
 * the text while the bright copy inside it slides back, so only transforms change per frame.
 * The copy is drawn from `data-text` by CSS, so the text is in the DOM once, for screen
 * readers, find-in-page and copying.
 */
export const Shimmer = React.memo<ShimmerProps>(({ children, className, as: Component = 'span' }) => {
  return (
    <Component data-slot="shimmer" className={cn('shimmer', className)}>
      {children}
      <span aria-hidden className="shimmer-window">
        <span className="shimmer-band" data-text={children} />
      </span>
    </Component>
  );
});
Shimmer.displayName = 'Shimmer';
