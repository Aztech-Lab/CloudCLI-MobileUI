import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

/** KaTeX's remark and rehype plugins with its stylesheet: a chunk of its own (lazyMath). */
// `$…$` stays text: prose about prices and shell variables is far more common than inline math.
export const remarkMathPlugin = [remarkMath, { singleDollarTextMath: false }] as const;
export const rehypePlugins = [rehypeKatex];
