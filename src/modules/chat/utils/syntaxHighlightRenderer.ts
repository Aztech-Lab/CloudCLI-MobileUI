import { createElement } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { createStyleObject } from 'react-syntax-highlighter/dist/esm/create-element';

declare module 'react-syntax-highlighter/dist/esm/create-element' {
  /** The library's own token style merge (by class-name combinations), which it does not type. */
  export function createStyleObject(
    classNames: string[],
    elementStyle: CSSProperties,
    stylesheet: Stylesheet,
  ): CSSProperties;
}

type Stylesheet = { [selector: string]: CSSProperties };

/** A node of the highlighted tree, as react-syntax-highlighter hands it to a renderer. */
type CodeNode = {
  type: 'element' | 'text';
  value?: string | number;
  tagName?: unknown;
  properties?: { className: string[]; style?: CSSProperties; [key: string]: unknown };
  children?: CodeNode[];
};

type RendererProps = { rows: CodeNode[]; stylesheet: Stylesheet };

/**
 * What one stylesheet's tokens render with: the class names it does not
 * style itself (they stay on the element) and, per class list, the merged
 * inline style.
 */
type StylesheetLookups = {
  selectorClasses: ReadonlySet<string>;
  styleByClasses: Map<string, CSSProperties>;
};

const lookupsByStylesheet = new WeakMap<Stylesheet, StylesheetLookups>();

const lookupsFor = (stylesheet: Stylesheet): StylesheetLookups => {
  const known = lookupsByStylesheet.get(stylesheet);
  if (known) return known;
  const created = {
    selectorClasses: new Set(Object.keys(stylesheet).flatMap((selector) => selector.split('.'))),
    styleByClasses: new Map<string, CSSProperties>(),
  };
  lookupsByStylesheet.set(stylesheet, created);
  return created;
};

/**
 * Renders highlighted code exactly as react-syntax-highlighter's default
 * renderer does with inline styles — same elements, class names, styles and
 * keys — but works out each token's style once per class list instead of once
 * per token. The library rebuilds the list of every class its stylesheet
 * names, with a linear `includes` per class, for every single token: a
 * 14-line block took over 100 ms to render, nearly all of it there.
 *
 * Pass with `wrapLines={false}`: a renderer otherwise turns line wrapping on.
 */
export function renderHighlightedRows({ rows, stylesheet }: RendererProps): ReactNode {
  const { selectorClasses, styleByClasses } = lookupsFor(stylesheet);

  const styleFor = (classNames: string[], ownStyle: CSSProperties | undefined): CSSProperties => {
    if (ownStyle) return createStyleObject(classNames, { ...ownStyle }, stylesheet);
    const key = classNames.join(' ');
    const known = styleByClasses.get(key);
    if (known) return known;
    const style = createStyleObject(classNames, {}, stylesheet);
    styleByClasses.set(key, style);
    return style;
  };

  const renderNode = (node: CodeNode, key: string): ReactNode => {
    if (node.type === 'text') return node.value;
    const { className: classNames, style: ownStyle, ...properties } = node.properties!;
    const className = [
      ...(classNames.includes('token') ? ['token'] : []),
      ...classNames.filter((name) => !selectorClasses.has(name)),
    ].join(' ');
    return createElement(
      node.tagName as string,
      { key, ...properties, className: className || undefined, style: styleFor(classNames, ownStyle) },
      (node.children ?? []).map((child, index) => renderNode(child, `code-segment-1-${index}`)),
    );
  };

  return rows.map((node, index) => renderNode(node, `code-segment-${index}`));
}
