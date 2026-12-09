import type { CSSProperties } from 'react';

/** The box every chat code block's lines sit in, highlighted (HighlightedCode) or not (PlainCode). */
export const CODE_BLOCK_STYLE: CSSProperties = {
  margin: 0,
  borderRadius: 0,
  fontSize: '0.8125rem',
  lineHeight: 1.6,
  padding: '0.5rem 1rem 1rem',
  // The container owns the background so the label row and code read as one panel.
  background: 'transparent',
};

export const CODE_FONT_FAMILY = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';
