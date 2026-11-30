import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import postcss from 'postcss';
import tailwind from 'tailwindcss';
import { expect, test } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const repoFile = (name: string) => path.join(repoRoot, name);
/** At-rules whose body is declarations by design. */
const DESCRIPTOR_AT_RULES = new Set(['font-face', 'page', 'property', 'counter-style', 'font-palette-values']);

/**
 * Tailwind reads every token of the source as a candidate class, and the classes of
 * index.css's own @layer rules answer to variants and the ! modifier. A code token
 * that happens to match one (`!user`) makes it emit a copy of the whole rule group
 * with every selector that lacks the class removed: rules with an empty selector,
 * and declarations left directly inside an at-rule. Browsers drop them, esbuild
 * reports them as syntax errors, and a broken prelude can swallow the rule after it.
 */
test('Tailwind emits no rule without a selector and no declaration outside a rule', async () => {
  const from = repoFile('src/index.css');
  const result = await postcss([tailwind(repoFile('tailwind.config.js'))]).process(readFileSync(from, 'utf8'), { from });

  const emptySelectors: string[] = [];
  const bareDeclarations: string[] = [];
  result.root.walkRules((rule) => {
    if (!rule.selector.trim()) emptySelectors.push(rule.toString().slice(0, 80));
  });
  result.root.walkAtRules((atRule) => {
    if (DESCRIPTOR_AT_RULES.has(atRule.name)) return;
    atRule.each((node) => {
      if (node.type === 'decl') bareDeclarations.push(`@${atRule.name} ${atRule.params} { ${node.toString()} }`);
    });
  });

  expect(emptySelectors).toEqual([]);
  expect(bareDeclarations).toEqual([]);
}, 60_000);
