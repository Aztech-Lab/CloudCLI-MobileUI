/**
 * [local] A surface's outline with iOS continuous corners (docs/fork/THEMING.md,
 * "Continuous corners"). Rendered as the surface's first children; it draws the surface's fill
 * and line from the surface's own CSS geometry (border-box size, corner radii, side widths), so
 * radii stay theme tokens. Two layers, as CSS paints a box: the fill under the content, the line
 * over it (a CSS border is never covered by the children, which overflow clips to the padding
 * box; here a child that reaches the edge would cover a line drawn beneath it). A theme opts in: by default the outline is hidden and the
 * surface paints its own CSS border; a theme that shows it paints the surface transparent
 * and colours the outline's two parts (--corner-fill, --corner-line).
 *
 * The geometry is rewritten straight into the DOM, never through React state: on every resize
 * of the host, and for every outline at once when what the CSS geometry depends on changes
 * without a resize (a theme switch, a new device pixel ratio). The host also gets
 * `--corner-clip`, the same shape as a clip-path, for a surface whose children reach into
 * its corners.
 */

import { useLayoutEffect, useRef } from 'react';

import { cornerOutline } from '@/shared/continuousCorners';
import type { CornerRadii, SideWidths } from '@/shared/continuousCorners';

const px = (value: string) => Number.parseFloat(value) || 0;

const radiiOf = (style: CSSStyleDeclaration): CornerRadii => [
  px(style.borderTopLeftRadius),
  px(style.borderTopRightRadius),
  px(style.borderBottomRightRadius),
  px(style.borderBottomLeftRadius),
];

const sidesOf = (style: CSSStyleDeclaration): SideWidths => [
  px(style.borderTopWidth),
  px(style.borderRightWidth),
  px(style.borderBottomWidth),
  px(style.borderLeftWidth),
];

/** Sizes a layer to the host's border box; it sits in the host's padding box. */
function placeLayer(layer: SVGSVGElement, sides: SideWidths, width: number, height: number) {
  layer.setAttribute('viewBox', `0 0 ${width} ${height}`);
  Object.assign(layer.style, { top: `${-sides[0]}px`, left: `${-sides[3]}px`, width: `${width}px`, height: `${height}px` });
}

function drawOutline(fillLayer: SVGSVGElement, lineLayer: SVGSVGElement, host: HTMLElement, width: number, height: number) {
  const style = getComputedStyle(host);
  const sides = sidesOf(style);
  const { fill, line, clip } = cornerOutline(width, height, radiiOf(style), sides);
  fillLayer.firstElementChild!.setAttribute('d', fill);
  lineLayer.firstElementChild!.setAttribute('d', line);
  placeLayer(fillLayer, sides, width, height);
  placeLayer(lineLayer, sides, width, height);
  host.style.setProperty('--corner-clip', `path('${clip}')`);
}

/**
 * Every mounted outline, redrawn together when the root's theme or the device pixel ratio
 * changes. Watched only while an outline is mounted.
 */
const outlines = {
  redraws: new Set<() => void>(),
  stop: () => {},

  add(redraw: () => void) {
    if (this.redraws.size === 0) this.stop = watchRoot(() => this.redraws.forEach((each) => each()));
    this.redraws.add(redraw);
  },

  delete(redraw: () => void) {
    this.redraws.delete(redraw);
    if (this.redraws.size === 0) this.stop();
  },
};

/** The root attributes a theme is chosen by (shared/skin.ts, shared/themeMode.ts). */
const THEME_ATTRIBUTES = ['class', 'data-skin', 'data-skin-family'];

function watchRoot(onChange: () => void): () => void {
  const themes = new MutationObserver(onChange);
  themes.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRIBUTES });
  let resolution: MediaQueryList;
  const watchResolution = () => {
    resolution = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    resolution.addEventListener('change', onResolution, { once: true });
  };
  const onResolution = () => {
    onChange();
    watchResolution();
  };
  watchResolution();
  return () => {
    themes.disconnect();
    resolution.removeEventListener('change', onResolution);
  };
}

export function ContinuousCorners() {
  const fillRef = useRef<SVGSVGElement>(null);
  const lineRef = useRef<SVGSVGElement>(null);

  useLayoutEffect(() => {
    const fillLayer = fillRef.current!;
    const lineLayer = lineRef.current!;
    const host = fillLayer.parentElement!;
    host.dataset.corners = 'continuous';
    let size = { width: 0, height: 0 };
    const redraw = () => drawOutline(fillLayer, lineLayer, host, size.width, size.height);
    const observer = new ResizeObserver(([entry]) => {
      const [{ inlineSize, blockSize }] = entry.borderBoxSize;
      size = { width: inlineSize, height: blockSize };
      redraw();
    });
    observer.observe(host, { box: 'border-box' });
    outlines.add(redraw);
    return () => {
      outlines.delete(redraw);
      observer.disconnect();
      delete host.dataset.corners;
      host.style.removeProperty('--corner-clip');
    };
  }, []);

  return (
    <>
      <svg ref={fillRef} data-slot="corner-outline" data-part="fill" aria-hidden="true" focusable="false">
        <path />
      </svg>
      <svg ref={lineRef} data-slot="corner-outline" data-part="line" aria-hidden="true" focusable="false">
        <path fillRule="evenodd" />
      </svg>
    </>
  );
}
