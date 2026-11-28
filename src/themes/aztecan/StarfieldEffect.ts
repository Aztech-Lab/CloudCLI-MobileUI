import { useEffect } from 'react';

import type { ThemeOptionValues } from '../types';

import { showStarfield, unmountStarfield } from './starfield';

/**
 * [local] The Aztecan sky, as the theme's effect: a new random starfield once per
 * page load and again when the stars option changes, none while it is off, and
 * removed when the theme is left (SkinProvider unmounts the effect). CSS animates it.
 */
export function StarfieldEffect({ options }: { options: ThemeOptionValues }) {
  const stars = options.stars;
  useEffect(() => {
    if (stars === 'off') return undefined;
    showStarfield(document);
    return () => unmountStarfield(document);
  }, [stars]);
  return null;
}
