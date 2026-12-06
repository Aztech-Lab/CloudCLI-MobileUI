/**
 * [local] iOS continuous corners (docs/fork/THEMING.md, "Continuous corners"). CSS
 * `border-radius` draws a circular arc: the curvature jumps from 0 to 1/r where a straight
 * edge meets it, a kink an iOS eye sees at once. UIKit's `cornerCurve = .continuous` eases
 * the curvature in and out over about 1.6r of each edge. Safari has no `corner-shape` yet,
 * so the outline is drawn as SVG paths built here: pure geometry, no DOM.
 *
 * Each corner is the Figma "corner smoothing" construction (a cubic, a shortened circular
 * arc, a cubic), which at a smoothing of 0.6 matches UIKit's continuous corner.
 */

export const CORNER_SMOOTHING = 0.6;

/** Radii of the four corners, clockwise from the top left, in px. */
export type CornerRadii = readonly [topLeft: number, topRight: number, bottomRight: number, bottomLeft: number];
/** Widths of the four sides, clockwise from the top, in px (CSS's order). */
export type SideWidths = readonly [top: number, right: number, bottom: number, left: number];
export type Box = { x: number; y: number; width: number; height: number };

type CornerCurve = { a: number; b: number; c: number; d: number; p: number; arc: number; r: number };

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * One corner's curve. `budget` is how much of each edge it may take: when the box is too
 * small for the full ease (p = 1.6r), the smoothing shrinks first, and the corner tends to
 * a plain circular arc, as UIKit's does on a capsule.
 */
function cornerCurve(r: number, budget: number): CornerCurve {
  const p = Math.min((1 + CORNER_SMOOTHING) * r, budget);
  const smoothing = r > 0 ? Math.max(0, Math.min(CORNER_SMOOTHING, budget / r - 1)) : 0;
  const arcDegrees = 90 * (1 - smoothing);
  const arc = Math.sin(toRadians(arcDegrees / 2)) * r * Math.SQRT2;
  const alpha = (90 - arcDegrees) / 2;
  const beta = 45 * smoothing;
  const c = r * Math.tan(toRadians(alpha / 2)) * Math.cos(toRadians(beta));
  const d = c * Math.tan(toRadians(beta));
  const b = (p - arc - c - d) / 3;
  return { a: 2 * b, b, c, d, p, arc, r };
}

const n = (value: number) => Number(value.toFixed(3));

/**
 * One corner as relative path commands, drawn clockwise. `(u, v)` turns the top-right
 * corner's local frame (u along the edge it leaves, v along the edge it enters) into the
 * corner's real directions.
 */
function cornerCommands({ a, b, c, d, arc, r }: CornerCurve, u: readonly [number, number], v: readonly [number, number]): string {
  if (r <= 0) return '';
  const at = (along: number, across: number) => `${n(along * u[0] + across * v[0])} ${n(along * u[1] + across * v[1])}`;
  return [
    `c${at(a, 0)} ${at(a + b, 0)} ${at(a + b + c, d)}`,
    `a${n(r)} ${n(r)} 0 0 1 ${at(arc, arc)}`,
    `c${at(d, c)} ${at(d, b + c)} ${at(d, a + b + c)}`,
  ].join('');
}

/** Clockwise from the top left: the direction each corner leaves along, and enters along. */
const CORNER_FRAMES = [
  { u: [0, -1], v: [1, 0] }, // top left: leaves the left edge upwards, enters the top edge
  { u: [1, 0], v: [0, 1] }, // top right
  { u: [0, 1], v: [-1, 0] }, // bottom right
  { u: [-1, 0], v: [0, -1] }, // bottom left
] as const;

/** A box with continuous corners, as one closed SVG path. */
export function continuousRectPath({ x, y, width, height }: Box, radii: CornerRadii): string {
  const budget = Math.min(width, height) / 2;
  const [tl, tr, br, bl] = radii.map((r) => cornerCurve(Math.max(0, Math.min(r, budget)), budget));
  const [ftl, ftr, fbr, fbl] = CORNER_FRAMES;
  return [
    `M${n(x)} ${n(y + height - bl.p)}`,
    `L${n(x)} ${n(y + tl.p)}`,
    cornerCommands(tl, ftl.u, ftl.v),
    `L${n(x + width - tr.p)} ${n(y)}`,
    cornerCommands(tr, ftr.u, ftr.v),
    `L${n(x + width)} ${n(y + height - br.p)}`,
    cornerCommands(br, fbr.u, fbr.v),
    `L${n(x + bl.p)} ${n(y + height)}`,
    cornerCommands(bl, fbl.u, fbl.v),
    'Z',
  ].join('');
}

/**
 * The border's inner edge, as CSS defines it: the box inset by each side's width, and each
 * corner's radius reduced by the wider of its two sides (iOS's concentric rule).
 */
export function innerBox({ x, y, width, height }: Box, radii: CornerRadii, [top, right, bottom, left]: SideWidths): { box: Box; radii: CornerRadii } {
  const [tl, tr, br, bl] = radii;
  const inset = (r: number, ...sides: number[]) => Math.max(0, r - Math.max(...sides));
  return {
    box: { x: x + left, y: y + top, width: Math.max(0, width - left - right), height: Math.max(0, height - top - bottom) },
    radii: [inset(tl, top, left), inset(tr, top, right), inset(br, bottom, right), inset(bl, bottom, left)],
  };
}

/** What a surface's outline draws, in its border box's coordinates. */
export type CornerOutline = {
  /** The whole shape: the surface's fill, under its line, as CSS paints a background. */
  fill: string;
  /** The border alone: the outer edge and the inner one, to be filled even-odd. */
  line: string;
  /**
   * The shape as a clip for the surface's children, half a px outside the outline: a clip on
   * the outline's own edge would antialias that edge twice and thin it.
   */
  clip: string;
};

const CLIP_BLEED_PX = 0.5;

export function cornerOutline(width: number, height: number, radii: CornerRadii, sides: SideWidths): CornerOutline {
  const outer = continuousRectPath({ x: 0, y: 0, width, height }, radii);
  const inner = innerBox({ x: 0, y: 0, width, height }, radii, sides);
  const bleed = CLIP_BLEED_PX;
  const clip = continuousRectPath(
    { x: -bleed, y: -bleed, width: width + 2 * bleed, height: height + 2 * bleed },
    radii.map((r) => (r > 0 ? r + bleed : 0)) as unknown as CornerRadii,
  );
  return { fill: outer, line: outer + continuousRectPath(inner.box, inner.radii), clip };
}
