import { memo } from 'react';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';

import { SyntaxHighlighter } from '@/shared/syntaxHighlighter';
import { renderHighlightedRows } from '@/modules/chat/utils/syntaxHighlightRenderer';
import { buildSyntaxTheme } from '@/modules/chat/utils/syntaxHighlightTheme';
import type { PrismStyleSheet } from '@/modules/chat/utils/syntaxHighlightTheme';
import { CODE_BLOCK_STYLE, CODE_FONT_FAMILY } from '@/modules/chat/transcript/codeBlockStyle';

/**
 * One style object for both themes: switching between the two Prism objects
 * re-tokenized every mounted code block, so the theme-dependent values are CSS
 * variables and the toggle is a style recalculation instead.
 */
const syntaxTheme = buildSyntaxTheme(oneLight as PrismStyleSheet, oneDark as PrismStyleSheet);

// The `:root`/`.dark` declarations backing syntaxTheme.style. Injected once
// because the values are derived from the Prism theme objects at runtime and so
// cannot live in index.css. ThemeContext toggles `.dark` on <html>, which is
// what repaints the tokens.
const SYNTAX_THEME_STYLE_ELEMENT_ID = 'cc-syntax-theme';
if (!document.getElementById(SYNTAX_THEME_STYLE_ELEMENT_ID)) {
  const styleElement = document.createElement('style');
  styleElement.id = SYNTAX_THEME_STYLE_ELEMENT_ID;
  styleElement.textContent = syntaxTheme.css;
  document.head.appendChild(styleElement);
}

/**
 * The highlighted lines of a chat code block, a chunk of its own (Markdown loads it lazily).
 * Memoized on the text, so a block re-renders only when its code changes: a streamed reply
 * re-renders its blocks on every flush, and react-markdown hands each one fresh props.
 */
export default memo(function HighlightedCode({ language, code }: { language: string; code: string }) {
  return (
    <SyntaxHighlighter
      language={language}
      style={syntaxTheme.style}
      customStyle={CODE_BLOCK_STYLE}
      // A fresh object: the highlighter writes `whiteSpace` into the one it is given.
      codeTagProps={{ style: { fontFamily: CODE_FONT_FAMILY, background: 'transparent' } }}
      wrapLines={false}
      renderer={renderHighlightedRows}
    >
      {code}
    </SyntaxHighlighter>
  );
});
