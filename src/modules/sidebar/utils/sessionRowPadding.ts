import { cn } from '@/shared/utils';

/**
 * The right padding a desktop row reserves for its pin and options menu, which sit over
 * it. On touch, a row whose pin is left out (`quietOnTouch` and not pinned) gives that
 * share back to its title.
 */
export const pinRowPadding = (hasPins: boolean, pinLeftOutOnTouch: boolean) => (
  hasPins ? cn('pr-[4.5rem]', pinLeftOutOnTouch && 'touch:pr-11') : 'pr-11'
);
