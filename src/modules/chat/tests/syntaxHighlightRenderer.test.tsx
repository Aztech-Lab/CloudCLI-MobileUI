import assert from 'node:assert/strict';

import { renderToStaticMarkup } from 'react-dom/server';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { test } from 'vitest';

import { SyntaxHighlighter } from '@/shared/syntaxHighlighter';
import { renderHighlightedRows } from '@/modules/chat/utils/syntaxHighlightRenderer';
import { buildSyntaxTheme } from '@/modules/chat/utils/syntaxHighlightTheme';
import type { PrismStyleSheet } from '@/modules/chat/utils/syntaxHighlightTheme';

/**
 * The cached renderer must produce exactly what the library's default renderer
 * does: it only skips recomputing each token's style. Compared as markup over
 * blocks that exercise nested tokens, multi-line tokens and an unknown grammar.
 */

const SAMPLES: Array<[string, string]> = [
  ['typescript', 'export async function* exportCsv(rows: AsyncIterable<Row>): AsyncGenerator<string> {\n  let header: string[] | null = null;\n  /* a\n  multi-line comment */\n  for await (const row of rows) {\n    yield `${header?.join(",")}\\n`; // tail\n  }\n}'],
  ['tsx', 'const App = () => <div className="x" onClick={() => go(1)}>{items.map((i) => <Item key={i} />)}</div>;'],
  ['python', 'def f(x: int) -> str:\n    """Doc\n    string."""\n    return f"{x!r}"  # comment\n'],
  ['bash', 'for f in *.ts; do echo "$f" | sed -e \'s/a/b/\' > /dev/null; done'],
  ['json', '{\n  "a": [1, 2.5, true, null],\n  "b": { "c": "d" }\n}'],
  ['diff', '--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-old\n+new\n context'],
  ['css', '.a > b:hover { color: rgb(1 2 3 / 50%); --x: calc(1px + 2em); }'],
  ['markdown', '# Title\n\n- item `code`\n\n```js\nconst a = 1;\n```'],
  ['sql', "SELECT a, COUNT(*) FROM t WHERE b = 'x' GROUP BY a;"],
  ['not-a-language', 'plain <text> & "quotes"'],
  ['text', ''],
];

const STYLESHEETS: Array<[string, PrismStyleSheet]> = [
  ['the chat theme', buildSyntaxTheme(oneLight as PrismStyleSheet, oneDark as PrismStyleSheet).style],
  ['oneDark', oneDark as PrismStyleSheet],
];

test('the cached renderer renders exactly what the default renderer does', () => {
  for (const [themeName, style] of STYLESHEETS) {
    for (const [language, code] of SAMPLES) {
      const expected = renderToStaticMarkup(<SyntaxHighlighter language={language} style={style}>{code}</SyntaxHighlighter>);
      const actual = renderToStaticMarkup(
        <SyntaxHighlighter language={language} style={style} wrapLines={false} renderer={renderHighlightedRows}>{code}</SyntaxHighlighter>,
      );
      assert.equal(actual, expected, `${language} under ${themeName}`);
    }
  }
});
