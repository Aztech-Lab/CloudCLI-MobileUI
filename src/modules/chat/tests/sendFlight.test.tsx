import React from 'react';
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/modules/i18n';
import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { SendFlightContext } from '@/modules/chat/context/SendFlightContext';
import {
  criticallyDampedSpring,
  flightKeyframes,
  flipFrom,
  glideKeyframes,
  inflate,
  intersect,
  landsInView,
  progressAt,
  sampleCurve,
  SendFlights,
  underdampedSpring,
} from '@/modules/chat/utils/sendFlight';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { ChatMessage } from '@/shared/types';

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });

describe('send flight geometry', () => {
  it('maps the bubble onto the composer text about its bottom-right corner', () => {
    // Composer text at the bottom left; the bubble rests higher up, on the right.
    const origin = box(20, 600, 100, 30);
    const final = box(300, 500, 125, 40);
    expect(flipFrom(origin, final)).toEqual({ dx: 120 - 425, dy: 630 - 540, scale: 0.8 });
  });

  it('scales uniformly, never up, and not below half', () => {
    // One wide composer line that wraps into a tall bubble: it leaves at its own size, undistorted.
    expect(flipFrom(box(0, 0, 400, 38), box(0, 0, 290, 81)).scale).toBe(1);
    expect(flipFrom(box(0, 0, 20, 38), box(0, 0, 100, 60)).scale).toBe(0.5);
  });

  it('starts a copy wider than its text where the text starts, not off the composer edge', () => {
    // "ok" (24px at x=10) against a 128px bubble: half size is 64px, so its left edge is the text's.
    expect(flipFrom(box(10, 560, 24, 30), box(310, 440, 128, 60))).toEqual({ dx: 10 + 64 - 438, dy: 590 - 500, scale: 0.5 });
  });

  it('grows and clips boxes', () => {
    expect(inflate(box(10, 10, 20, 20), { top: 1, right: 2, bottom: 3, left: 4 })).toEqual(box(6, 9, 26, 24));
    expect(intersect(box(0, 0, 100, 100), box(50, 80, 100, 100))).toEqual(box(50, 80, 50, 20));
    expect(intersect(box(0, 0, 10, 10), box(20, 20, 5, 5))).toEqual(box(20, 20, 0, 0));
  });

  it('lands only where the bubble rests in view', () => {
    const pane = box(0, 100, 400, 500);
    expect(landsInView(box(0, 520, 200, 60), pane)).toBe(true);
    // Taller than the pane, but hanging from a bottom edge in it.
    expect(landsInView(box(0, -400, 200, 1000), pane)).toBe(true);
    expect(landsInView(box(0, 620, 200, 60), pane)).toBe(false);
    expect(landsInView(box(0, 0, 200, 60), pane)).toBe(false);
    expect(landsInView(box(0, 0, 0, 0), box(0, 0, 0, 0))).toBe(false);
  });

  // The flight's own axes, on its own grid: every 8 ms over 480 ms.
  const grid = { durationMs: 480, stepMs: 8 };
  const up = sampleCurve(underdampedSpring({ dampingRatio: 0.72, angularFrequency: 16 }), { settleMs: 480, ...grid });
  const across = sampleCurve(criticallyDampedSpring({ angularFrequency: 24 }), { settleMs: 300, ...grid });

  it('rises on a spring that overshoots about 4% once and settles', () => {
    expect(up).toHaveLength(61);
    expect(up[0]).toBe(0);
    expect(up.at(-1)).toBe(1);
    const peak = Math.max(...up);
    expect(peak).toBeGreaterThan(1.03);
    expect(peak).toBeLessThan(1.06);
    // Once past its peak it only falls back to rest, ending within half a percent of it.
    const fallBack = up.slice(up.indexOf(peak));
    fallBack.slice(1).forEach((value, i) => expect(value).toBeLessThanOrEqual(fallBack[i]!));
    expect(Math.abs(up.at(-2)! - 1)).toBeLessThan(0.005);
  });

  it('moves across and scales without overshoot, at rest by 300 ms', () => {
    across.slice(1).forEach((value, i) => expect(value).toBeGreaterThanOrEqual(across[i]!));
    expect(Math.max(...across)).toBe(1);
    // Sample 38 is 304 ms in: at rest from there, and only just short of it before.
    expect(across.slice(38)).toEqual(Array(23).fill(1));
    expect(across[37]).toBeGreaterThan(0.99);
    // It leads the rise: two thirds of the way across at 96 ms, the rise about half way.
    expect(across[12]).toBeGreaterThan(0.65);
    expect(across[12]! - up[12]!).toBeGreaterThan(0.1);
  });

  it('plays samples linearly, as keyframes with linear easing do', () => {
    expect(progressAt([0, 0.5, 1], 0.25)).toBe(0.25);
    expect(progressAt([0, 1.2, 1], 0.75)).toBeCloseTo(1.1);
    expect(progressAt([0, 1.2, 1], 1.5)).toBe(1);
    expect(progressAt([0, 1.2, 1], 0)).toBe(0);
  });

  it('builds each keyframe from the across, up and scale progress of its sample, solid all the way', () => {
    const frames = flightKeyframes({ dx: -300, dy: 90, scale: 0.8 }, { across: [0, 0.5, 1, 1], up: [0, 0.25, 1.04, 1] });
    expect(frames).toEqual([
      { transform: 'translate(-300px, 90px) scale(0.8)' },
      { transform: 'translate(-150px, 67.5px) scale(0.9)' },
      { transform: expect.stringMatching(/^translate\(0px, -3\.6\d*px\) scale\(1\)$/) },
      { transform: 'translate(0px, 0px) scale(1)' },
    ]);
  });

  it('glides rows from where they were drawn to their place, overshooting with the spring', () => {
    expect(glideKeyframes(120, [0, 0.5, 1.04, 1])).toEqual([
      { transform: 'translateY(120px)' },
      { transform: 'translateY(60px)' },
      { transform: expect.stringMatching(/^translateY\(-4\.8\d*px\)$/) },
      { transform: 'translateY(0px)' },
    ]);
  });
});

type FakeAnimation = {
  cancel: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  playState: AnimationPlayState;
  currentTime: number;
};
type AnimateCall = { element: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions; animation: FakeAnimation };

let animateCalls: AnimateCall[];
let reducedMotion: boolean;
let frames: Map<number, FrameRequestCallback>;

/** Runs the callbacks waiting for the next frame. */
const nextFrame = () => {
  const due = [...frames.values()];
  frames.clear();
  due.forEach((callback) => callback(performance.now()));
};

beforeEach(() => {
  animateCalls = [];
  reducedMotion = false;
  frames = new Map();
  // jsdom has no Web Animations; record what would have run.
  Element.prototype.animate = vi.fn(function animate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const animation: FakeAnimation = {
      cancel: vi.fn(() => { animation.playState = 'idle'; }),
      addEventListener: vi.fn(),
      playState: 'running',
      currentTime: 0,
    };
    animateCalls.push({ element: this, keyframes, options, animation });
    return animation as unknown as Animation;
  }) as unknown as Element['animate'];
  let frameId = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id);
  });
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' && reducedMotion,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList);
});

afterEach(() => {
  delete (Element.prototype as Partial<Element>).animate;
  document.body.innerHTML = '';
});

const rectOf = (element: Element, rect: ReturnType<typeof box>) => {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height }));
};

/** A pane 466x500 at the top of the viewport, and the flights landing in it. */
function setup({ followsEnd = true } = {}) {
  const pane = document.createElement('div');
  document.body.append(pane);
  rectOf(pane, box(0, 0, 466, 500));
  const scrollToEnd = vi.fn();
  const flights = new SendFlights({ pane: { current: pane }, followsEnd: () => followsEnd, scrollToEnd });
  return { pane, flights, scrollToEnd };
}

function bubbleIn(pane: HTMLElement) {
  const bubble = pane.appendChild(document.createElement('div'));
  bubble.style.padding = '9px 14px 7px';
  rectOf(bubble, box(300, 420, 150, 60));
  return bubble;
}

const flyingCopies = () => [...document.body.querySelectorAll(':scope > .chat-message.user[aria-hidden="true"]')];

describe('SendFlights', () => {
  it('flies a launched message once, from the composer text to its bubble', () => {
    const { pane, flights, scrollToEnd } = setup();
    flights.launch('local_send_1', box(20, 560, 80, 22), { toEnd: true });
    const bubble = bubbleIn(pane);

    const flight = flights.land('local_send_1', bubble);

    expect(flight).not.toBeNull();
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    const [copy] = flyingCopies();
    expect(copy?.getAttribute('style')).toContain('left: 300px; top: 420px; width: 150px; height: 60px');
    // Origin grown by the bubble's padding: (6, 551, 108, 38); bubble (300, 420, 150, 60).
    const [onCopy, onBubble] = animateCalls;
    expect(onCopy?.element).toBe(copy);
    expect(onCopy?.keyframes[0]).toEqual({ transform: `translate(${114 - 450}px, ${589 - 480}px) scale(0.72)` });
    expect(onCopy?.options).toMatchObject({ duration: 480, fill: 'backwards' });
    // The spring is in the keyframes; the easing itself is plain linear, which every Safari takes.
    expect(onCopy?.options.easing).toBe('linear');
    expect(onCopy?.keyframes.length).toBeGreaterThan(10);
    expect(onBubble?.element).toBe(bubble);
    expect(onBubble?.keyframes).toEqual([{ opacity: 0 }, { opacity: 0 }]);

    // The same row mounting again (scrolled back into view) does not fly.
    expect(flights.land('local_send_1', bubble)).toBeNull();
    expect(animateCalls).toHaveLength(2);
  });

  it('does not fly a row nothing launched: history, another device, a reply', () => {
    const { pane, flights, scrollToEnd } = setup();
    flights.launch('local_send_1', box(20, 560, 80, 22), { toEnd: true });
    expect(flights.land('row-from-history', bubbleIn(pane))).toBeNull();
    expect(scrollToEnd).not.toHaveBeenCalled();
    expect(animateCalls).toHaveLength(0);
  });

  it('launches nothing under reduced motion', () => {
    reducedMotion = true;
    const { pane, flights } = setup();
    flights.launch('local_send_1', box(20, 560, 80, 22), { toEnd: true });
    expect(flights.land('local_send_1', bubbleIn(pane))).toBeNull();
    expect(animateCalls).toHaveLength(0);
    expect(flyingCopies()).toHaveLength(0);
  });

  it('leaves the reader where they are when they do not follow the end, and skips a landing out of view', () => {
    const { pane, flights, scrollToEnd } = setup({ followsEnd: false });
    flights.launch('steer-1', box(20, 560, 80, 22), { toEnd: false });
    const bubble = bubbleIn(pane);
    rectOf(bubble, box(300, 900, 150, 60));
    expect(flights.land('steer-1', bubble)).toBeNull();
    expect(scrollToEnd).not.toHaveBeenCalled();
    expect(animateCalls).toHaveLength(0);
  });

  it('drops a launch whose row never mounted in time', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { pane, flights } = setup();
    flights.launch('local_send_1', box(20, 560, 80, 22), { toEnd: true });
    now.mockReturnValue(3500);
    expect(flights.land('local_send_1', bubbleIn(pane))).toBeNull();
  });

  it('removes the copy and shows the bubble when the row unmounts mid-flight', () => {
    const { pane, flights } = setup();
    flights.launch('local_send_1', box(20, 560, 80, 22), { toEnd: true });
    const flight = flights.land('local_send_1', bubbleIn(pane));
    expect(flyingCopies()).toHaveLength(1);
    flight?.cancel();
    expect(flyingCopies()).toHaveLength(0);
    animateCalls.forEach(({ animation }) => expect(animation.cancel).toHaveBeenCalled());
  });

  it('keeps the copy over its bubble when the transcript scrolls under it', () => {
    const { pane, flights } = setup();
    flights.launch('local_send_1', box(20, 560, 80, 22), { toEnd: true });
    const bubble = bubbleIn(pane);
    flights.land('local_send_1', bubble);
    rectOf(bubble, box(300, 380, 150, 60));
    pane.dispatchEvent(new Event('scroll'));
    expect(flyingCopies()[0]?.getAttribute('style')).toContain('top: 380px');
  });
});

/**
 * A transcript in a 466x500 pane: rows 100px tall and 12px apart inside the
 * rows wrapper, placed by the pane's scroll position, which starts at the end.
 */
function transcript(rowCount: number) {
  const pane = document.body.appendChild(document.createElement('div'));
  rectOf(pane, box(0, 0, 466, 500));
  const wrapper = pane.appendChild(document.createElement('div'));
  wrapper.dataset.slot = 'transcript-rows';
  let scrollTop = 0;
  let height = 0;
  Object.defineProperty(pane, 'scrollTop', { get: () => scrollTop, set: (value: number) => { scrollTop = value; } });
  Object.defineProperty(pane, 'scrollHeight', { get: () => height });
  const placed = (element: Element, top: number, rect: (top: number) => ReturnType<typeof box>) => {
    vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => {
      const { left, top: y, width, height: h } = rect(top - scrollTop);
      return DOMRect.fromRect({ x: left, y, width, height: h });
    });
  };
  const addRow = () => {
    const row = wrapper.appendChild(document.createElement('div'));
    placed(row, height, (top) => box(0, top, 466, 100));
    height += 112;
    return row;
  };
  const scrollToEnd = vi.fn(() => { scrollTop = height - 500; });
  Array.from({ length: rowCount }, addRow);
  scrollToEnd();
  const flights = new SendFlights({ pane: { current: pane }, followsEnd: () => true, scrollToEnd });
  /** Sends a message: it launches, its row is added, its bubble lands. */
  const send = (rowId: string) => {
    flights.launch(rowId, box(20, 560, 80, 22), { toEnd: true });
    const top = height;
    const row = addRow();
    const bubble = row.appendChild(document.createElement('div'));
    placed(bubble, top, (y) => box(300, y + 20, 150, 60));
    return { row, flight: flights.land(rowId, bubble) };
  };
  return { pane, rows: [...wrapper.children], send, scroll: (to: number) => { scrollTop = to; } };
}

const glidesOn = (rows: Element[]) => animateCalls.filter(({ element }) => rows.includes(element));

describe('the glide of the rows above a landed bubble', () => {
  it('starts the rows the reader sees where they were drawn and ends them in place, from the next frame', () => {
    const { rows, send } = transcript(10);
    const { row } = send('local_send_1');
    expect(glidesOn([...rows, row])).toHaveLength(0);

    nextFrame();

    // The send scrolled the pane by one row (112px). Rows 5 to 9 show in the pane once drawn 112px lower;
    // rows 0 to 4 do not, and the landing bubble's own row stays put.
    const glides = glidesOn([...rows, row]);
    expect(glides.map(({ element }) => rows.indexOf(element))).toEqual([9, 8, 7, 6, 5]);
    glides.forEach(({ keyframes, options }) => {
      expect(keyframes[0]).toEqual({ transform: 'translateY(112px)' });
      expect(keyframes.at(-1)).toEqual({ transform: 'translateY(0px)' });
      expect(options).toMatchObject({ duration: 480, easing: 'linear' });
    });
  });

  it('stops, rows in place, when the reader touches the transcript', () => {
    const { pane, rows, send } = transcript(10);
    send('local_send_1');
    nextFrame();
    const glides = glidesOn(rows);
    expect(glides).toHaveLength(5);

    pane.dispatchEvent(new Event('pointerdown'));

    glides.forEach(({ animation }) => expect(animation.cancel).toHaveBeenCalledTimes(1));
  });

  it('glides nothing under reduced motion', () => {
    reducedMotion = true;
    const { rows, send } = transcript(10);
    send('local_send_1');
    nextFrame();
    expect(glidesOn(rows)).toHaveLength(0);
  });

  it('jumps as before for a send from far up the transcript, which would grow the scrollable area', () => {
    const { rows, send, scroll } = transcript(10);
    scroll(100);
    send('local_send_1');
    nextFrame();
    expect(glidesOn(rows)).toHaveLength(0);
  });

  it('starts nothing when the bubble goes away before the frame (the session changed)', () => {
    const { rows, send } = transcript(10);
    const { flight } = send('local_send_1');
    flight?.cancel();
    nextFrame();
    expect(glidesOn(rows)).toHaveLength(0);
  });

  it('carries the rows on from where they are drawn when another send lands mid-glide', () => {
    const { rows, send } = transcript(10);
    const first = send('local_send_1');
    nextFrame();
    const firstGlides = glidesOn(rows);
    // 96 ms in, the rows have 46% of the way still to go: 112 x 0.4611 = 51.6px below their place.
    firstGlides.forEach(({ animation }) => { animation.currentTime = 96; });

    send('local_send_2');
    firstGlides.forEach(({ animation }) => expect(animation.cancel).toHaveBeenCalled());
    nextFrame();

    const glides = glidesOn([first.row, ...rows]).filter(({ animation }) => animation.playState === 'running');
    // The first send's row starts one row lower; the rows above it also by what was left of their glide.
    expect(glides[0]?.element).toBe(first.row);
    expect(glides[0]?.keyframes[0]).toEqual({ transform: 'translateY(112px)' });
    expect(glides[1]?.element).toBe(rows[9]);
    expect(glides[1]?.keyframes[0]?.transform).toMatch(/^translateY\(163\.6\d*px\)$/);
  });
});

describe('a user bubble in the transcript', () => {
  const userRow = (rowId: string): ChatMessage => normalizedToChatMessages([{
    id: rowId,
    sessionId: 'session-1',
    timestamp: '2026-11-28T12:00:00.000Z',
    provider: 'claude',
    kind: 'text',
    role: 'user',
    content: 'Ship it',
  }])[0]!;

  const renderRow = (flights: SendFlights | null, message: ChatMessage) => render(
    <UiPreferencesProvider>
      <SendFlightContext.Provider value={flights}>
        <MessageComponent message={message} prevMessage={null} createDiff={() => []} provider="claude" />
      </SendFlightContext.Provider>
    </UiPreferencesProvider>,
  );

  it('lands the flight of the send that launched it, once', () => {
    const { flights } = setup();
    const message = userRow('local_send_1');
    expect(message.rowId).toBe('local_send_1');
    flights.launch('local_send_1', box(20, 560, 80, 22), { toEnd: true });
    // jsdom lays nothing out; give every element the bubble's rect.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 300, y: 420, width: 150, height: 60 }));

    const first = renderRow(flights, message);
    expect(animateCalls.map(({ keyframes }) => keyframes[0])).toEqual([
      expect.objectContaining({ transform: expect.stringMatching(/^translate/) }),
      { opacity: 0 },
    ]);
    expect(animateCalls[1]?.element.classList.contains('rounded-2xl')).toBe(true);

    // LazyMessageRow swapping it out and back in.
    first.unmount();
    renderRow(flights, message);
    expect(animateCalls).toHaveLength(2);
  });

  it('stays still for a row loaded from history, and outside a live chat', () => {
    const { flights } = setup();
    renderRow(flights, userRow('5f0c-history'));
    renderRow(null, userRow('local_send_2'));
    expect(animateCalls).toHaveLength(0);
  });
});
