import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  classifySwipe,
  resolveSwipeAction,
  useWorkspaceSwipeNavigation,
} from '@/modules/project-workspace/hooks/useWorkspaceSwipeNavigation';
import { inspectTouchTarget, scrollersKeepSwipe } from '@/modules/project-workspace/utils/touchTarget';
import { getBuiltInTabs } from '@/modules/project-workspace/hooks/useWorkspaceTabs';
import type { AppTab } from '@/shared/types';

const TABS: AppTab[] = ['chat', 'files', 'git', 'shell'];

describe('workspace tab order', () => {
  it('puts the shell tab last, after the optional tabs', () => {
    expect(getBuiltInTabs(false, false).map((tab) => tab.id)).toEqual(['chat', 'files', 'git', 'shell']);
    expect(getBuiltInTabs(true, true).map((tab) => tab.id)).toEqual(['chat', 'files', 'git', 'browser', 'tasks', 'shell']);
  });
});

describe('resolveSwipeAction', () => {
  it('moves to the neighbouring tab', () => {
    expect(resolveSwipeAction(TABS, 'files', 'next')).toEqual({ type: 'tab', tab: 'git' });
    expect(resolveSwipeAction(TABS, 'files', 'previous')).toEqual({ type: 'tab', tab: 'chat' });
  });

  it('opens the menu when swiping back from the first tab', () => {
    expect(resolveSwipeAction(TABS, 'chat', 'previous')).toEqual({ type: 'menu' });
  });

  it('on the home screen (no tabs) only swiping back does something: it opens the menu', () => {
    expect(resolveSwipeAction([], 'chat', 'previous')).toEqual({ type: 'menu' });
    expect(resolveSwipeAction([], 'chat', 'next')).toBeNull();
  });

  it('does nothing past the last tab or for an unknown tab', () => {
    expect(resolveSwipeAction(TABS, 'shell', 'next')).toBeNull();
    expect(resolveSwipeAction(TABS, 'tasks', 'next')).toBeNull();
  });
});

describe('classifySwipe', () => {
  it('maps finger direction to tab direction', () => {
    expect(classifySwipe(-120, 10, 200, 400)).toBe('next');
    expect(classifySwipe(120, -10, 200, 400)).toBe('previous');
  });

  it('rejects short, diagonal, vertical and slow movements', () => {
    expect(classifySwipe(-40, 0, 200, 400)).toBeNull();
    expect(classifySwipe(-120, 90, 200, 400)).toBeNull();
    expect(classifySwipe(10, 300, 200, 400)).toBeNull();
    expect(classifySwipe(-120, 0, 1500, 400)).toBeNull();
  });

  it('scales the distance threshold with a wide container', () => {
    // 12% of 1000px = 120px
    expect(classifySwipe(-100, 0, 200, 1000)).toBeNull();
    expect(classifySwipe(-130, 0, 200, 1000)).toBe('next');
  });
});

function makeScrollable(element: HTMLElement, scrollLeft: number) {
  element.style.overflowX = 'auto';
  Object.defineProperty(element, 'scrollWidth', { configurable: true, value: 800 });
  Object.defineProperty(element, 'clientWidth', { configurable: true, value: 300 });
  element.scrollLeft = scrollLeft;
}

describe('inspectTouchTarget', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function mount(html: string) {
    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.appendChild(container);
    return container;
  }

  it('lets plain content swipe, with no scrollers to wait for', () => {
    const container = mount('<div><p id="t">hello</p></div>');
    expect(inspectTouchTarget(container.querySelector('#t'), container)).toEqual([]);
  });

  it('keeps inputs, editable content, opted-out subtrees and fixed overlays', () => {
    const container = mount(`
      <textarea id="ta"></textarea>
      <div contenteditable="true"><span id="ce">x</span></div>
      <div data-no-swipe-nav><span id="opt">x</span></div>
      <div style="position: fixed"><span id="fx">x</span></div>
    `);
    // jsdom does not derive isContentEditable from the attribute.
    const editable = container.querySelector('[contenteditable]') as HTMLElement;
    Object.defineProperty(editable, 'isContentEditable', { value: true });

    for (const id of ['ta', 'ce', 'opt', 'fx']) {
      expect(inspectTouchTarget(container.querySelector(`#${id}`), container)).toBeNull();
    }
  });

  it('snapshots the horizontal scrollers under the finger and which way each can scroll', () => {
    const container = mount('<div id="scroller"><code id="code">long line</code></div><div id="fits"><p id="p">x</p></div>');
    const scroller = container.querySelector('#scroller') as HTMLElement;
    (container.querySelector('#fits') as HTMLElement).style.overflowX = 'auto';

    makeScrollable(scroller, 0);
    expect(inspectTouchTarget(container.querySelector('#code'), container)).toEqual([
      { element: scroller, scrollLeft: 0, canScroll: { next: true, previous: false } },
    ]);
    // overflow-x: auto with nothing to scroll is not a scroller.
    expect(inspectTouchTarget(container.querySelector('#p'), container)).toEqual([]);

    makeScrollable(scroller, 500);
    expect(inspectTouchTarget(container.querySelector('#code'), container)).toEqual([
      { element: scroller, scrollLeft: 500, canScroll: { next: false, previous: true } },
    ]);
  });
});

describe('scrollersKeepSwipe', () => {
  function scrollerAt(scrollLeft: number, canScroll: { next: boolean; previous: boolean }) {
    const element = document.createElement('div');
    element.scrollLeft = scrollLeft;
    return { element, scrollLeft, canScroll };
  }

  it('lets content scroll until it reaches its end, then lets the swipe through', () => {
    const atStart = [scrollerAt(0, { next: true, previous: false })];
    expect(scrollersKeepSwipe(atStart, 'next')).toBe(true);
    expect(scrollersKeepSwipe(atStart, 'previous')).toBe(false);
    expect(scrollersKeepSwipe([], 'next')).toBe(false);
  });

  it('keeps a swipe that scrolled a scroller to its end during the drag', () => {
    const snapshot = scrollerAt(500, { next: false, previous: true });
    // At touchend it reads as "at its left end": only the snapshot shows it moved.
    snapshot.element.scrollLeft = 0;
    expect(scrollersKeepSwipe([snapshot], 'previous')).toBe(true);
  });
});

function touchEvent(type: string, x: number, y: number, fingers = 1) {
  const event = new Event(type, { bubbles: true });
  const touch = { clientX: x, clientY: y };
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : Array(fingers).fill(touch) });
  Object.defineProperty(event, 'changedTouches', { value: [touch] });
  return event;
}

describe('useWorkspaceSwipeNavigation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  const DRAWER_WIDTH = 300;

  function setup(activeTab: AppTab, enabled = true, tabIds: AppTab[] = TABS) {
    const container = document.createElement('div');
    const target = document.createElement('p');
    container.appendChild(target);
    document.body.appendChild(container);
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 400 });

    const onSelectTab = vi.fn();
    const handle = { width: () => DRAWER_WIDTH, follow: vi.fn(), settle: vi.fn() };
    const drawer = { get: () => handle, install: () => () => {} };
    renderHook(() => useWorkspaceSwipeNavigation({
      enabled,
      container,
      tabIds,
      activeTab,
      onSelectTab,
      drawer,
    }));
    return { container, target, onSelectTab, drawer: handle };
  }

  function swipe(target: Element, fromX: number, toX: number, fingers = 1) {
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    target.dispatchEvent(touchEvent('touchstart', fromX, 300, fingers));
    target.dispatchEvent(touchEvent('touchmove', (fromX + toX) / 2, 305, fingers));
    now += 200;
    target.dispatchEvent(touchEvent('touchend', toX, 310));
  }

  it('switches to the next and previous tab, never touching the drawer', () => {
    const next = setup('files');
    swipe(next.target, 300, 150);
    expect(next.onSelectTab).toHaveBeenCalledWith('git');

    document.body.innerHTML = '';
    const previous = setup('files');
    swipe(previous.target, 100, 260);
    expect(previous.onSelectTab).toHaveBeenCalledWith('chat');
    expect(previous.drawer.follow).not.toHaveBeenCalled();
    expect(previous.drawer.settle).not.toHaveBeenCalled();
  });

  it('pulls the drawer out with the finger when dragging right from chat, and opens it past 30%', () => {
    const { target, onSelectTab, drawer } = setup('chat');
    swipe(target, 100, 260);
    // The move to x=180 carries the drawer 80 px out of 300.
    expect(drawer.follow).toHaveBeenCalledWith(80 - DRAWER_WIDTH, expect.closeTo(80 / DRAWER_WIDTH));
    expect(drawer.settle).toHaveBeenCalledWith(true);
    expect(onSelectTab).not.toHaveBeenCalled();
  });

  it('puts the drawer back after a short slow drag', () => {
    const { target, drawer } = setup('chat');
    swipe(target, 100, 150);
    expect(drawer.follow).toHaveBeenCalled();
    expect(drawer.settle).toHaveBeenCalledWith(false);
  });

  it('waits for the finger to leave the tap slop, and leaves steep drags to the scroll', () => {
    const { target, drawer } = setup('chat');
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    target.dispatchEvent(touchEvent('touchstart', 100, 300));
    target.dispatchEvent(touchEvent('touchmove', 106, 302));
    expect(drawer.follow).not.toHaveBeenCalled();
    // Then mostly down: a scroll, for the rest of the touch.
    target.dispatchEvent(touchEvent('touchmove', 112, 330));
    target.dispatchEvent(touchEvent('touchmove', 250, 335));
    now += 200;
    target.dispatchEvent(touchEvent('touchend', 260, 335));
    expect(drawer.follow).not.toHaveBeenCalled();
    expect(drawer.settle).not.toHaveBeenCalled();
  });

  it('holds the transcript still while the drawer follows the finger', () => {
    const { container, drawer } = setup('chat');
    const pane = document.createElement('div');
    pane.style.overflowY = 'auto';
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 600 });
    const row = document.createElement('p');
    pane.appendChild(row);
    container.appendChild(pane);

    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    row.dispatchEvent(touchEvent('touchstart', 100, 300));
    row.dispatchEvent(touchEvent('touchmove', 160, 305));
    expect(pane.style.overflowY).toBe('hidden');
    now += 200;
    row.dispatchEvent(touchEvent('touchend', 260, 310));
    expect(pane.style.overflowY).toBe('');
    expect(drawer.settle).toHaveBeenCalledWith(true);
  });

  it('on the home screen a drag right pulls the drawer out, and a forward swipe does nothing', () => {
    const back = setup('chat', true, []);
    swipe(back.target, 100, 260);
    expect(back.drawer.settle).toHaveBeenCalledWith(true);

    document.body.innerHTML = '';
    const forward = setup('chat', true, []);
    swipe(forward.target, 300, 150);
    expect(forward.drawer.follow).not.toHaveBeenCalled();
    expect(forward.drawer.settle).not.toHaveBeenCalled();
    expect(forward.onSelectTab).not.toHaveBeenCalled();
  });

  it('leaves edge swipes to the system in a browser tab', () => {
    const { target, onSelectTab, drawer } = setup('chat');
    swipe(target, 10, 200);
    expect(drawer.follow).not.toHaveBeenCalled();
    expect(drawer.settle).not.toHaveBeenCalled();
    expect(onSelectTab).not.toHaveBeenCalled();
  });

  it('does not switch tabs when the drag itself scrolled a table to its end', () => {
    const { target, onSelectTab } = setup('files');
    const table = document.createElement('div');
    target.appendChild(table);
    makeScrollable(table, 0);

    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    table.dispatchEvent(touchEvent('touchstart', 300, 300));
    // The browser scrolls the table to its right end while the finger moves left.
    table.scrollLeft = 500;
    table.dispatchEvent(touchEvent('touchmove', 200, 302));
    now += 200;
    table.dispatchEvent(touchEvent('touchend', 150, 304));
    expect(onSelectTab).not.toHaveBeenCalled();

    // A fresh swipe on the table, now at its end, moves on to the next tab.
    swipe(table, 300, 150);
    expect(onSelectTab).toHaveBeenCalledWith('git');
  });

  it('puts the drawer back when a second finger lands, and does nothing when disabled', () => {
    const multi = setup('chat');
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    multi.target.dispatchEvent(touchEvent('touchstart', 100, 300));
    multi.target.dispatchEvent(touchEvent('touchmove', 200, 305));
    multi.target.dispatchEvent(touchEvent('touchstart', 200, 305, 2));
    expect(multi.drawer.settle).toHaveBeenCalledWith(false);
    now += 100;

    document.body.innerHTML = '';
    const disabled = setup('files', false);
    swipe(disabled.target, 300, 150);
    expect(disabled.onSelectTab).not.toHaveBeenCalled();
  });
});
