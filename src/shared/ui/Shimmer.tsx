import * as React from 'react';

import { cn } from '@/shared/utils';

type ShimmerProps = {
  children: string;
  className?: string;
  as?: React.ElementType;
};

/**
 * A status label that breathes: it dims and brightens in place (index.css, "Shimmer").
 * Used by the chat module for in-progress labels and streaming placeholder text.
 *
 * The text is drawn once and only its opacity animates, on the compositor. An earlier sweep
 * drew a second, bright copy of the text over it, and on some text the two drifted apart.
 */
export const Shimmer = React.memo<ShimmerProps>(({ children, className, as: Component = 'span' }) => {
  return (
    <Component data-slot="shimmer" className={cn('shimmer', className)}>
      {children}
    </Component>
  );
});
Shimmer.displayName = 'Shimmer';
