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
  inflate,
  intersect,
  landsInView,
  sampleCurve,
  SendFlights,
  underdampedSpring,
} from '@/modules/chat/utils/sendFlight';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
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

  it('builds each keyframe from the across, up and scale progress of its sample, solid all the way', () => {
    const frames = flightKeyframes({ dx: -300, dy: 90, scale: 0.8 }, { across: [0, 0.5, 1, 1], up: [0, 0.25, 1.04, 1] });
    expect(frames).toEqual([
      { transform: 'translate(-300px, 90px) scale(0.8)' },
      { transform: 'translate(-150px, 67.5px) scale(0.9)' },
      { transform: expect.stringMatching(/^translate\(0px, -3\.6\d*px\) scale\(1\)$/) },
      { transform: 'translate(0px, 0px) scale(1)' },
    ]);
  });
});

type FakeAnimation = { cancel: ReturnType<typeof vi.fn>; addEventListener: ReturnType<typeof vi.fn> };
type AnimateCall = { element: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions; animation: FakeAnimation };

let animateCalls: AnimateCall[];
let reducedMotion: boolean;

beforeEach(() => {
  animateCalls = [];
  reducedMotion = false;
  // jsdom has no Web Animations; record what would have run.
  Element.prototype.animate = vi.fn(function animate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const animation: FakeAnimation = { cancel: vi.fn(), addEventListener: vi.fn() };
    animateCalls.push({ element: this, keyframes, options, animation });
    return animation as unknown as Animation;
  }) as unknown as Element['animate'];
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' && reducedMotion,
    media: query,
  }) as MediaQueryList);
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
