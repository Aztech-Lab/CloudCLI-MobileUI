/**
 * The send flight: a message the user sends from this tab is thrown up out of
 * the composer into its place in the transcript, as in Messages.
 *
 * The composer launches a flight when it adds the optimistic row, keyed by the
 * row's store id and carrying where the text sat (`launch`). The row's bubble
 * lands it when it mounts (`land`, through `useSendFlightLanding`): the launch
 * is taken once, so a remount, a history row or another device's message
 * finds nothing and does not move.
 *
 * The bubble does not fly itself. The composer is outside the transcript's
 * scroll pane, which clips and contains its rows, and a transform on a row
 * would also grow the pane's scrollable area while it flies. A copy of the
 * landed bubble flies instead, fixed to the viewport above everything, while
 * the real bubble holds its place invisibly; it shows again in the frame the
 * copy lands. Only transform and opacity animate, so the flight runs on the
 * compositor and changes no layout. See docs/fork/TRANSCRIPT.md.
 */

import type { RefObject } from 'react';

/** A viewport-relative rectangle; a DOMRect is one. */
type Box = { left: number; top: number; width: number; height: number };

/** How a box is mapped onto another: a translation and a uniform scale about its bottom-right corner. */
type Flip = { dx: number; dy: number; scale: number };

const IDENTITY: Flip = { dx: 0, dy: 0, scale: 1 };

/** Flight time; the spring has settled to within a pixel by then. */
const FLIGHT_MS = 420;

/** A launch the transcript has not landed by then never will (another chat is open now). */
const LAUNCH_TTL_MS = 2000;

/** The copy leaves slightly transparent and is solid by the time it lands. */
const START_OPACITY = 0.6;

/** The smallest the copy leaves at, for a word or two in the composer. */
const MIN_SCALE = 0.5;

const right = (box: Box): number => box.left + box.width;
const bottom = (box: Box): number => box.top + box.height;
const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

/** `box` grown by `insets` on each side. */
export function inflate(box: Box, insets: { top: number; right: number; bottom: number; left: number }): Box {
  return {
    left: box.left - insets.left,
    top: box.top - insets.top,
    width: box.width + insets.left + insets.right,
    height: box.height + insets.top + insets.bottom,
  };
}

/** The part of `a` inside `b`; empty (zero-sized) when they do not overlap. */
export function intersect(a: Box, b: Box): Box {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(0, Math.min(right(a), right(b)) - left),
    height: Math.max(0, Math.min(bottom(a), bottom(b)) - top),
  };
}

/**
 * The transform that puts the bubble at `final` over `origin`, about the
 * bubble's bottom-right corner (a user bubble hangs from it): the bottoms
 * meet, the bubble is as wide as the origin within [MIN_SCALE, 1] of itself,
 * and its right edge is on the origin's, unless that would start it left of
 * the origin: a word or two, narrower than even the smallest copy, starts
 * where the text starts instead of off the composer's edge.
 *
 * The scale is uniform. The copy is a picture of the landed bubble, whose
 * text wraps to the bubble's width, not the composer's: one wide line in the
 * composer may be a block of three in the bubble, and fitting the copy to
 * both of the origin's sides would smear its text. Nor does it start larger
 * than it lands: the typed text and the bubble's are about the same size.
 */
export function flipFrom(origin: Box, final: Box): Flip {
  const scale = clamp(origin.width / final.width, MIN_SCALE, 1);
  return {
    dx: Math.max(right(origin), origin.left + scale * final.width) - right(final),
    dy: bottom(origin) - bottom(final),
    scale,
  };
}

const toTransform = ({ dx, dy, scale }: Flip): string => `translate(${dx}px, ${dy}px) scale(${scale})`;

/** From `from` to where the bubble rests. The same function list at both ends, so the spring's overshoot extrapolates past it. */
/**
 * The flight as keyframes, one per spring sample, played with linear easing:
 * the spring lives in the keyframes rather than in a CSS `linear()` easing,
 * which iOS Safari before 17.2 rejects (the flight then never played). The
 * copy leaves slightly transparent and is solid when it lands.
 */
export function flightKeyframes(from: Flip, progress: readonly number[]): Keyframe[] {
  const last = progress.length - 1;
  return progress.map((p, i) => ({
    transform: toTransform({
      dx: from.dx * (1 - p),
      dy: from.dy * (1 - p),
      scale: from.scale + (IDENTITY.scale - from.scale) * p,
    }),
    opacity: START_OPACITY + (1 - START_OPACITY) * (i / last),
  }));
}

/**
 * A damped spring's step response, sampled: it overshoots once by
 * e^(-ζπ/√(1-ζ²)) and settles. `samples` points over `durationMs`, the last
 * pinned to 1.
 */
export function springProgress({ dampingRatio, angularFrequency, durationMs, samples }: {
  dampingRatio: number;
  angularFrequency: number;
  durationMs: number;
  samples: number;
}): number[] {
  const damped = angularFrequency * Math.sqrt(1 - dampingRatio ** 2);
  const decay = dampingRatio * angularFrequency;
  const at = (seconds: number): number => (
    1 - Math.exp(-decay * seconds) * (Math.cos(damped * seconds) + (decay / damped) * Math.sin(damped * seconds))
  );
  return Array.from({ length: samples }, (_, i) => (
    i === samples - 1 ? 1 : Number(at((i / (samples - 1)) * (durationMs / 1000)).toFixed(4))
  ));
}

/** About 5% overshoot, settled within FLIGHT_MS. */
const SPRING = springProgress({ dampingRatio: 0.68, angularFrequency: 18, durationMs: FLIGHT_MS, samples: 32 });

/** Whether a bubble at `final` comes to rest where the reader sees it: its bottom edge, which it hangs from, is in the pane. */
export function landsInView(final: Box, pane: Box): boolean {
  return final.height > 0 && bottom(final) > pane.top && bottom(final) <= bottom(pane) + 1;
}

/** Text styles a measuring copy of a textarea needs to wrap its text the same way. */
const TEXT_LAYOUT_PROPERTIES = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant', 'font-feature-settings',
  'line-height', 'letter-spacing', 'word-spacing', 'text-transform', 'text-indent', 'tab-size',
  'white-space', 'overflow-wrap', 'word-break', 'direction', 'text-align',
] as const;

/**
 * Where the text in a textarea is drawn, clipped to what is visible of it.
 * A textarea exposes no text geometry, so a hidden copy of its content box
 * lays the same text out with the same styles, and the text's box in the copy
 * is moved onto the textarea's content box.
 */
export function textareaTextBox(textarea: HTMLTextAreaElement): Box {
  const style = getComputedStyle(textarea);
  const px = (property: string): number => parseFloat(style.getPropertyValue(property));
  const outer = textarea.getBoundingClientRect();
  const content: Box = {
    left: outer.left + px('border-left-width') + px('padding-left'),
    top: outer.top + px('border-top-width') + px('padding-top'),
    width: textarea.clientWidth - px('padding-left') - px('padding-right'),
    height: textarea.clientHeight - px('padding-top') - px('padding-bottom'),
  };

  const mirror = document.createElement('div');
  TEXT_LAYOUT_PROPERTIES.forEach((property) => mirror.style.setProperty(property, style.getPropertyValue(property)));
  Object.assign(mirror.style, {
    position: 'fixed', left: '0', top: '0', width: `${content.width}px`,
    padding: '0', border: '0', visibility: 'hidden', pointerEvents: 'none',
  });
  const text = mirror.appendChild(document.createElement('span'));
  text.textContent = textarea.value;
  document.body.append(mirror);
  const inMirror = text.getBoundingClientRect();
  const mirrorBox = mirror.getBoundingClientRect();
  mirror.remove();

  return intersect({
    left: content.left + inMirror.left - mirrorBox.left,
    top: content.top + inMirror.top - mirrorBox.top - textarea.scrollTop,
    width: inMirror.width,
    height: inMirror.height,
  }, content);
}

/** Where an element's text is drawn, clipped to the element (it may scroll). */
function textBoxOf(element: HTMLElement): Box {
  const range = document.createRange();
  range.selectNodeContents(element);
  return intersect(range.getBoundingClientRect(), element.getBoundingClientRect());
}

function paddingOf(element: HTMLElement): { top: number; right: number; bottom: number; left: number } {
  const style = getComputedStyle(element);
  return {
    top: parseFloat(style.paddingTop),
    right: parseFloat(style.paddingRight),
    bottom: parseFloat(style.paddingBottom),
    left: parseFloat(style.paddingLeft),
  };
}

const prefersReducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The transcript a flight lands in. */
export type TranscriptPane = {
  /** The scrolling pane the rows live in. */
  pane: RefObject<HTMLElement>;
  /** Whether the reader follows the end of the transcript. */
  followsEnd: () => boolean;
  /** Scrolls the pane to its end, synchronously. */
  scrollToEnd: () => void;
};

type Launch = {
  origin: Box;
  /** The send scrolls the transcript to its end, whether or not the reader followed it. */
  toEnd: boolean;
  at: number;
};

/** One copy in the air. */
class Flight {
  private readonly animations: Animation[];
  private readonly end: () => void;

  constructor(bubble: HTMLElement, pane: HTMLElement, from: Flip) {
    const copy = flyingCopyOf(bubble);
    document.body.append(copy);
    const follow = () => placeOver(copy, bubble.getBoundingClientRect());
    follow();
    // The transcript may still scroll under a flight (a reply's first row, the
    // composer settling): the copy keeps to its bubble, so it lands on it.
    pane.addEventListener('scroll', follow, { passive: true });
    this.end = () => {
      pane.removeEventListener('scroll', follow);
      copy.remove();
    };
    const flight = copy.animate(flightKeyframes(from, SPRING), { duration: FLIGHT_MS, easing: 'linear', fill: 'backwards' });
    flight.addEventListener('finish', this.end);
    this.animations = [flight, bubble.animate([{ opacity: 0 }, { opacity: 0 }], { duration: FLIGHT_MS })];
  }

  /** The bubble went away mid-flight (its row unmounted). */
  cancel(): void {
    this.animations.forEach((animation) => animation.cancel());
    this.end();
  }
}

function placeOver(copy: HTMLElement, box: Box): void {
  Object.assign(copy.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
}

/**
 * A copy of the bubble inside a bare `.chat-message.user`, the ancestry the
 * themes draw a user bubble under, so it looks exactly like the bubble.
 */
function flyingCopyOf(bubble: HTMLElement): HTMLElement {
  const shell = document.createElement('div');
  shell.className = 'chat-message user';
  shell.setAttribute('aria-hidden', 'true');
  shell.inert = true;
  Object.assign(shell.style, {
    position: 'fixed', margin: '0', padding: '0', zIndex: '60', pointerEvents: 'none', transformOrigin: '100% 100%',
  });
  const copy = shell.appendChild(bubble.cloneNode(true) as HTMLElement);
  Object.assign(copy.style, { width: '100%', height: '100%', maxWidth: 'none', margin: '0' });
  return shell;
}

/**
 * The flights of one chat view: launches waiting for their row, and the places
 * a message can leave from besides the composer's textarea (a steered card).
 * Created by ChatInterface; the composer launches, the transcript lands.
 */
export class SendFlights {
  private readonly launches = new Map<string, Launch>();
  private readonly pads = new Map<string, HTMLElement>();

  constructor(private readonly transcript: TranscriptPane) {}

  /** The message stored under `rowId` leaves from `origin`. Nothing flies under reduced motion. */
  launch(rowId: string, origin: Box, { toEnd }: { toEnd: boolean }): void {
    if (prefersReducedMotion()) {
      return;
    }
    const now = performance.now();
    this.launches.forEach((launch, id) => {
      if (now - launch.at > LAUNCH_TTL_MS) this.launches.delete(id);
    });
    this.launches.set(rowId, { origin, toEnd, at: now });
  }

  /** The message stored under `rowId` leaves from the text of the pad named `padKey`, if it is on screen. */
  launchFromPad(padKey: string, rowId: string): void {
    const pad = this.pads.get(padKey);
    if (pad) {
      this.launch(rowId, textBoxOf(pad), { toEnd: false });
    }
  }

  /** Registers (or, with null, forgets) a place a message can leave from. */
  setPad(key: string, element: HTMLElement | null): void {
    if (element) {
      this.pads.set(key, element);
    } else {
      this.pads.delete(key);
    }
  }

  /**
   * The bubble of the row stored under `rowId` has mounted: fly it in if this
   * tab launched it and it comes to rest in view. Called while React commits,
   * before paint, so the first frame drawn already shows it at the composer.
   */
  land(rowId: string, bubble: HTMLElement): Flight | null {
    const launch = this.take(rowId);
    const pane = this.transcript.pane.current;
    if (!launch || !pane) {
      return null;
    }
    // The scroll the send would make a moment later, made now, so the bubble
    // is measured where it will rest instead of jumping there mid-flight.
    if (launch.toEnd || this.transcript.followsEnd()) {
      this.transcript.scrollToEnd();
    }
    const final = bubble.getBoundingClientRect();
    if (!landsInView(final, pane.getBoundingClientRect())) {
      return null;
    }
    // The bubble's padding around the composer's text, so its own text starts
    // about where the typed text was.
    return new Flight(bubble, pane, flipFrom(inflate(launch.origin, paddingOf(bubble)), final));
  }

  private take(rowId: string): Launch | null {
    const launch = this.launches.get(rowId);
    this.launches.delete(rowId);
    return launch && performance.now() - launch.at <= LAUNCH_TTL_MS ? launch : null;
  }
}

export type { Flight };
