import { useEffect, useLayoutEffect, useRef } from 'react';

/** Room left beside the active item when it is scrolled into view, so its neighbour peeks out. */
const PEEK = 24;

/** The strip's selected item: a tab (`aria-selected`) or a pill (`aria-current`). */
const ACTIVE = '[aria-selected="true"], [aria-current="true"]';

/**
 * [local] A horizontally scrolling strip of tabs or keys on a phone. It marks which edges hide
 * more (`data-fade-start`, `data-fade-end`; index.css fades those edges, so a cut-off tab reads as
 * "scroll for more") and keeps the active item in view when `activeKey` changes. Spread
 * `data-scroll-strip` on the element and pass the returned ref.
 */
export function useScrollStrip<T extends HTMLElement>(activeKey?: unknown) {
  const ref = useRef<T>(null);

  useEffect(() => {
    const strip = ref.current;
    if (!strip) {
      return;
    }
    const mark = () => {
      const { scrollLeft, scrollWidth, clientWidth } = strip;
      strip.toggleAttribute('data-fade-start', scrollLeft > 1);
      strip.toggleAttribute('data-fade-end', scrollLeft + clientWidth < scrollWidth - 1);
    };
    mark();
    strip.addEventListener('scroll', mark, { passive: true });
    const observer = new ResizeObserver(mark);
    observer.observe(strip);
    return () => {
      strip.removeEventListener('scroll', mark);
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const strip = ref.current;
    const active = strip?.querySelector<HTMLElement>(ACTIVE);
    if (!strip || !active) {
      return;
    }
    // Scrolls the strip only: scrollIntoView would also move the page or the panel around it.
    const bounds = strip.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < bounds.left) {
      strip.scrollLeft -= bounds.left - item.left + PEEK;
    } else if (item.right > bounds.right) {
      strip.scrollLeft += item.right - bounds.right + PEEK;
    }
  }, [activeKey]);

  return ref;
}
