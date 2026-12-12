import { useEffect, useReducer } from 'react';
import type { Options } from 'react-markdown';

type PluginList = NonNullable<Options['rehypePlugins']>;
type MathPlugins = { remarkMath: PluginList[number]; rehypePlugins: PluginList };

let loaded: MathPlugins | null = null;
let pending: Promise<MathPlugins> | null = null;

/**
 * Fetches KaTeX's chunk once; a failed fetch may be tried again. A chunk of an older build
 * resolves to nothing while staleChunkReload reloads the page: then this keeps waiting, as
 * lazyComponent does, and the message keeps its delimiters as text.
 */
export function loadMathPlugins(): Promise<MathPlugins> {
  pending ??= import('@/modules/chat/transcript/mathPlugins').then(
    (module) => (module
      ? (loaded = { remarkMath: module.remarkMathPlugin as PluginList[number], rehypePlugins: module.rehypePlugins })
      : new Promise<never>(() => undefined)),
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
