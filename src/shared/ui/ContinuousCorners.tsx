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
 * without a resize (a theme switch, a new device pixel ratio). All outlines share one
 * ResizeObserver and batch their reads before their writes (`outlines`). The host also gets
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

/** One mounted outline: its host, its two layers, its border-box size and the CSS geometry read with it. */
type Outline = {
  host: HTMLElement;
  fillLayer: SVGSVGElement;
  lineLayer: SVGSVGElement;
  width: number;
  height: number;
  radii: CornerRadii;
  sides: SideWidths;
};

/** Reads the host's CSS geometry (radii, side widths), which can change with its size (a capsule that opens into a card). */
function readGeometry(outline: Outline) {
  const style = getComputedStyle(outline.host);
  outline.radii = radiiOf(style);
  outline.sides = sidesOf(style);
}

function draw({ host, fillLayer, lineLayer, width, height, radii, sides }: Outline) {
  const { fill, line, clip } = cornerOutline(width, height, radii, sides);
  fillLayer.firstElementChild!.setAttribute('d', fill);
  lineLayer.firstElementChild!.setAttribute('d', line);
  placeLayer(fillLayer, sides, width, height);
  placeLayer(lineLayer, sides, width, height);
  host.style.setProperty('--corner-clip', `path('${clip}')`);
}

/**
 * Every mounted outline, behind one ResizeObserver. A batch of outlines (a page of transcript
 * rows mounting, a theme switch) reads every host's CSS first and then writes every outline:
 * reads and writes interleaved host by host made the browser recalculate the page's styles once
 * per host, which grew with the square of the rows on screen.
 */
const outlines = {
  byHost: new Map<Element, Outline>(),
  resizes: null as ResizeObserver | null,
  stopWatchingRoot: () => {},

  add(outline: Outline) {
    if (this.byHost.size === 0) {
      this.resizes = new ResizeObserver((entries) => this.resized(entries));
      this.stopWatchingRoot = watchRoot(() => this.redrawAll());
    }
    this.byHost.set(outline.host, outline);
    this.resizes!.observe(outline.host, { box: 'border-box' });
  },

  delete(outline: Outline) {
    this.byHost.delete(outline.host);
    this.resizes!.unobserve(outline.host);
    if (this.byHost.size === 0) {
      this.resizes!.disconnect();
      this.stopWatchingRoot();
    }
  },

  resized(entries: ResizeObserverEntry[]) {
    const changed = entries.flatMap((entry) => {
      const outline = this.byHost.get(entry.target);
      if (!outline) return [];
      const [{ inlineSize, blockSize }] = entry.borderBoxSize;
      outline.width = inlineSize;
      outline.height = blockSize;
      return [outline];
    });
    changed.forEach(readGeometry);
    changed.forEach(draw);
  },

  redrawAll() {
    const all = [...this.byHost.values()];
    all.forEach(readGeometry);
    all.forEach(draw);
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
    const host = fillLayer.parentElement!;
    host.dataset.corners = 'continuous';
    const outline: Outline = { host, fillLayer, lineLayer: lineRef.current!, width: 0, height: 0, radii: [0, 0, 0, 0], sides: [0, 0, 0, 0] };
    outlines.add(outline);
    return () => {
      outlines.delete(outline);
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
