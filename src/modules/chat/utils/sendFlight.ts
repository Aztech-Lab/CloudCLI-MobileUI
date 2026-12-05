/**
 * [local] The send flight: a message the user sends from this tab is thrown up out of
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
 * compositor and changes no layout.
 *
 * The motion is split by axis, as in Messages: across and scale settle fast
 * and never overshoot; up rises on a soft spring that overshoots slightly.
 * The rows above, which the send's scroll moved up to make room, glide up on
 * the same spring from where they were drawn instead of jumping (`Glide`).
 * Off unless Settings > MobileUI > Conversation > Send animation is on (ChatInterface then
 * creates the SendFlights). Ported from xenosxiny's bp-night-theme branch.
 */

import type { RefObject } from 'react';

/** A viewport-relative rectangle; a DOMRect is one. */
type Box = { left: number; top: number; width: number; height: number };

/** How a box is mapped onto another: a translation and a uniform scale about its bottom-right corner. */
type Flip = { dx: number; dy: number; scale: number };

const IDENTITY: Flip = { dx: 0, dy: 0, scale: 1 };

/** Flight time: the time the vertical spring takes to come to rest. */
const FLIGHT_MS = 480;

/** Across and scale are at rest by then. */
const ACROSS_MS = 300;

/** One keyframe every 8 ms: a frame at 120 Hz, so the linear steps between them never show. */
const STEP_MS = 8;

/** A launch the transcript has not landed by then never will (another chat is open now). */
const LAUNCH_TTL_MS = 2000;

/** Input that hands the transcript to the reader: a glide in progress stops for it. */
const READER_INPUT = ['pointerdown', 'wheel'] as const;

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

/** A motion's progress at `seconds` from its start: 0 where it leaves, 1 at rest. */
type Curve = (seconds: number) => number;

/** A damped spring's step response: it overshoots once, by e^(-ζπ/√(1-ζ²)), and settles. */
export function underdampedSpring({ dampingRatio, angularFrequency }: { dampingRatio: number; angularFrequency: number }): Curve {
  const damped = angularFrequency * Math.sqrt(1 - dampingRatio ** 2);
  const decay = dampingRatio * angularFrequency;
  return (seconds) => (
    1 - Math.exp(-decay * seconds) * (Math.cos(damped * seconds) + (decay / damped) * Math.sin(damped * seconds))
  );
}

/** A critically damped spring's step response: the fastest approach that never overshoots. */
export function criticallyDampedSpring({ angularFrequency }: { angularFrequency: number }): Curve {
  return (seconds) => 1 - (1 + angularFrequency * seconds) * Math.exp(-angularFrequency * seconds);
}

/**
 * `curve` sampled every `stepMs` over `durationMs`, scaled to be exactly 1 at
 * `settleMs` and held there: a spring that is within a pixel of rest closes
 * on it instead of stepping onto it in the last frame.
 */
export function sampleCurve(curve: Curve, { settleMs, durationMs, stepMs }: {
  settleMs: number;
  durationMs: number;
  stepMs: number;
}): number[] {
  const last = Math.round(durationMs / stepMs);
  const atRest = curve(settleMs / 1000);
  return Array.from({ length: last + 1 }, (_, i) => {
    const ms = (i / last) * durationMs;
    return ms >= settleMs ? 1 : Number((curve(ms / 1000) / atRest).toFixed(4));
  });
}

/** Linear between samples spread evenly over [0, 1], as a keyframe animation with linear easing plays them. */
export function progressAt(samples: readonly number[], fraction: number): number {
  const position = clamp(fraction, 0, 1) * (samples.length - 1);
  const below = Math.floor(position);
  const above = Math.min(below + 1, samples.length - 1);
  return samples[below] + (samples[above] - samples[below]) * (position - below);
}

/** The flight's progress on each axis, sampled on one time grid over FLIGHT_MS. */
export type FlightAxes = {
  /** Across and scale: at rest by ACROSS_MS, without overshoot. */
  across: readonly number[];
  /** Up: about 4% overshoot, at rest by FLIGHT_MS. */
  up: readonly number[];
};

const AXES: FlightAxes = {
  across: sampleCurve(criticallyDampedSpring({ angularFrequency: 24 }), { settleMs: ACROSS_MS, durationMs: FLIGHT_MS, stepMs: STEP_MS }),
  up: sampleCurve(underdampedSpring({ dampingRatio: 0.72, angularFrequency: 16 }), { settleMs: FLIGHT_MS, durationMs: FLIGHT_MS, stepMs: STEP_MS }),
};

/**
 * The flight as keyframes, one per sample, played with linear easing: the
 * springs live in the keyframes rather than in a CSS `linear()` easing, which
 * iOS Safari before 17.2 rejects (the flight then never played). The copy is
 * solid all the way, as a bubble in Messages is: it is the bubble.
 */
export function flightKeyframes(from: Flip, { across, up }: FlightAxes): Keyframe[] {
  return up.map((u, i) => ({
    transform: toTransform({
      dx: from.dx * (1 - across[i]),
      dy: from.dy * (1 - u),
      scale: from.scale + (IDENTITY.scale - from.scale) * across[i],
    }),
  }));
}

/** Rows drawn `delta` below their place, rising into it on the flight's vertical spring. */
export function glideKeyframes(delta: number, up: readonly number[]): Keyframe[] {
  return up.map((u) => ({ transform: `translateY(${delta * (1 - u)}px)` }));
}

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
  /** Where the transcript was scrolled to as the reader sent: the rows above glide from there. */
  scrollTop: number;
  at: number;
};

/** The viewport y where the pane's scrollable area ends: a box drawn past it would grow the area. */
function scrollEndOf(pane: HTMLElement): number {
  return pane.getBoundingClientRect().top + pane.clientTop + pane.scrollHeight - pane.scrollTop;
}

/** How far below its place each row was drawn when a glide stopped, for the next to carry on from. */
type Carried = (row: Element) => number;

const NOTHING_CARRIED: Carried = () => 0;

/** The rows above `row`, nearest first, as far up as one drawn `startOf(it)` lower shows in the pane. */
function rowsAbove(row: Element, paneTop: number, startOf: (row: Element) => number): HTMLElement[] {
  const rows: HTMLElement[] = [];
  for (
    let above = row.previousElementSibling;
    above && above.getBoundingClientRect().bottom + startOf(above) > paneTop;
    above = above.previousElementSibling
  ) {
    rows.push(above as HTMLElement);
  }
  return rows;
}

/**
 * The rows above a landed bubble, which the send's scroll just moved up,
 * glide up into place from where they were drawn instead of jumping. Only the
 * rows the reader can see move, by a transform, so layout, the scroll
 * position, the scroll anchor and the lazy rows' measurements stay as they
 * are; the landing bubble's own row stays put, so the copy still lands on it.
 *
 * Nothing glides when a row would be drawn past the end of the scrollable
 * area: a transformed box counts towards it, so the area would grow, and a
 * pinned pane would no longer read as pinned. That is a send from far up the
 * transcript, which jumps to the end as before.
 */
class Glide {
  private readonly stopForReader = () => {
    this.stop();
  };

  private constructor(
    private readonly pane: HTMLElement,
    /** Each row's distance below its place as the glide starts. */
    private readonly starts: Map<Element, number>,
    private readonly animations: Animation[],
  ) {
    READER_INPUT.forEach((type) => pane.addEventListener(type, this.stopForReader, { passive: true }));
    animations[0].addEventListener('finish', () => this.detach());
  }

  /**
   * Starts the glide of the rows above `bubble`'s row, which the send's scroll
   * moved up by `delta` (on top of what a glide it ended still `carried`), or
   * null when nothing would glide.
   */
  static start(bubble: HTMLElement, pane: HTMLElement, delta: number, carried: Carried): Glide | null {
    const row = bubble.closest('[data-slot="transcript-rows"] > *');
    const startOf = (each: Element): number => delta + carried(each);
    const rows = row && delta >= 0 ? rowsAbove(row, pane.getBoundingClientRect().top, startOf) : [];
    const end = scrollEndOf(pane);
    if (!rows.some((each) => startOf(each) > 0) || rows.some((each) => each.getBoundingClientRect().bottom + startOf(each) > end)) {
      return null;
    }
    return new Glide(pane, new Map(rows.map((each) => [each, startOf(each)])), rows.map((each) => (
      each.animate(glideKeyframes(startOf(each), AXES.up), { duration: FLIGHT_MS, easing: 'linear', fill: 'backwards' })
    )));
  }

  /** Puts the rows in their place at once; returns how far below it each was drawn. */
  stop(): Carried {
    const [lead] = this.animations;
    const left = lead.playState === 'running' ? 1 - progressAt(AXES.up, Number(lead.currentTime) / FLIGHT_MS) : 0;
    this.animations.forEach((animation) => animation.cancel());
    this.detach();
    return (row) => (this.starts.get(row) ?? 0) * left;
  }

  private detach(): void {
    READER_INPUT.forEach((type) => this.pane.removeEventListener(type, this.stopForReader));
  }
}

/** One copy in the air, and the glide of the rows above its bubble. */
class Flight {
  private readonly animations: Animation[];
  private readonly end: () => void;
  private readonly glideFrame: number;
  private glide: Glide | null = null;

  /**
   * The rows above glide from the next frame, before it paints: by then every
   * scroll the send makes (the landing's, the activity row's) is done, and
   * `startGlide` measures how far they moved.
   */
  constructor(bubble: HTMLElement, pane: HTMLElement, from: Flip, startGlide: () => Glide | null) {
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
    const flight = copy.animate(flightKeyframes(from, AXES), { duration: FLIGHT_MS, easing: 'linear', fill: 'backwards' });
    flight.addEventListener('finish', this.end);
    this.animations = [flight, bubble.animate([{ opacity: 0 }, { opacity: 0 }], { duration: FLIGHT_MS })];
    this.glideFrame = requestAnimationFrame(() => {
      this.glide = startGlide();
    });
  }

  /**
   * Ends it at once: the bubble went away mid-flight (its row unmounted, the
   * session changed), or another send landed. Returns how far below their
   * places the rows above were still drawn, for the next glide to carry on from.
   */
  cancel(): Carried {
    cancelAnimationFrame(this.glideFrame);
    this.animations.forEach((animation) => animation.cancel());
    this.end();
    return this.glide?.stop() ?? NOTHING_CARRIED;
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
  /** The latest flight: a new landing ends it, since both would move the same rows. */
  private latest: Flight | null = null;

  constructor(private readonly transcript: TranscriptPane) {}

  /** The message stored under `rowId` leaves from `origin`. Nothing flies under reduced motion. */
  launch(rowId: string, origin: Box, { toEnd }: { toEnd: boolean }): void {
    const pane = this.transcript.pane.current;
    if (!pane || prefersReducedMotion()) {
      return;
    }
    const now = performance.now();
    this.launches.forEach((launch, id) => {
      if (now - launch.at > LAUNCH_TTL_MS) this.launches.delete(id);
    });
    this.launches.set(rowId, { origin, toEnd, scrollTop: pane.scrollTop, at: now });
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
    // A send landing while the last one still flies: that one lands now, and
    // the rows glide on from where they are drawn.
    const carried = this.latest?.cancel() ?? NOTHING_CARRIED;
    // The bubble's padding around the composer's text, so its own text starts
    // about where the typed text was.
    this.latest = new Flight(
      bubble,
      pane,
      flipFrom(inflate(launch.origin, paddingOf(bubble)), final),
      () => Glide.start(bubble, pane, pane.scrollTop - launch.scrollTop, carried),
    );
    return this.latest;
  }

  private take(rowId: string): Launch | null {
    const launch = this.launches.get(rowId);
    this.launches.delete(rowId);
    return launch && performance.now() - launch.at <= LAUNCH_TTL_MS ? launch : null;
  }
}

export type { Flight };
