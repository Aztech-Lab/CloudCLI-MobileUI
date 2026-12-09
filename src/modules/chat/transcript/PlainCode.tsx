import type { CSSProperties } from 'react';

import { CODE_BLOCK_STYLE, CODE_FONT_FAMILY } from '@/modules/chat/transcript/codeBlockStyle';

const CODE_STYLE: CSSProperties = { fontFamily: CODE_FONT_FAMILY, background: 'transparent' };

/**
 * A code block's text without colour, in the highlighter's box and type: what Markdown shows
 * while the highlighter's chunk loads, so the block keeps its size when the colours arrive.
 */
export function PlainCode({ code }: { language: string; code: string }) {
  return (
    <pre style={CODE_BLOCK_STYLE}>
      <code style={CODE_STYLE}>{code}</code>
    </pre>
  );
}
