import { useEffect, useReducer } from 'react';
import type { Options } from 'react-markdown';

type PluginList = NonNullable<Options['rehypePlugins']>;
type MathPlugins = { remarkMath: PluginList[number]; rehypePlugins: PluginList };

let loaded: MathPlugins | null = null;
let pending: Promise<MathPlugins> | null = null;

/** Fetches KaTeX's chunk once; a failed fetch may be tried again. */
export function loadMathPlugins(): Promise<MathPlugins> {
  pending ??= import('@/modules/chat/transcript/mathPlugins').then(
    (module) => (loaded = { remarkMath: module.remarkMathPlugin as PluginList[number], rehypePlugins: module.rehypePlugins }),
    (error: unknown) => {
      pending = null;
      throw error;
    },
  );
  return pending;
}

/**
 * The math plugins once `wanted` (the text has a math delimiter), or null: null too while
 * KaTeX's chunk loads, and the caller re-renders when it arrives.
 */
export function useMathPlugins(wanted: boolean): MathPlugins | null {
  const [, arrived] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (wanted && !loaded) void loadMathPlugins().then(arrived);
  }, [wanted]);
  return wanted ? loaded : null;
}
