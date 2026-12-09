import { lazyComponent } from '@/shared/lazyComponent';
import { PlainCode } from '@/modules/chat/transcript/PlainCode';
import { loadMathPlugins } from '@/modules/chat/transcript/lazyMath';

// Prism and its grammars are a chunk of their own: most first screens show no code block, and
// a block that renders before the chunk arrives shows its text plain in the same box.
export const HighlightedCode = lazyComponent(() => import('@/modules/chat/transcript/HighlightedCode'), {
  preload: 'idle',
  fallback: PlainCode,
});

/** Fetches the highlighter's and KaTeX's chunks, for a caller that renders to static markup. */
export const loadMarkdownChunks = () => Promise.all([HighlightedCode.load(), loadMathPlugins()]);
