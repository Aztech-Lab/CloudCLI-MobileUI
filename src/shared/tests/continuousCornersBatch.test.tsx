import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

/** A ResizeObserver the test drives: every instance, what it watches, its callback. */
class DrivenResizeObserver {
  static instances: DrivenResizeObserver[] = [];
  observed = new Set<Element>();
  constructor(readonly callback: ResizeObserverCallback) {
    DrivenResizeObserver.instances.push(this);
  }
  observe(target: Element) { this.observed.add(target); }
  unobserve(target: Element) { this.observed.delete(target); }
  disconnect() { this.observed.clear(); }
  resize(targets: Element[]) {
    const entries = targets.map((target) => ({ target, borderBoxSize: [{ inlineSize: 120, blockSize: 40 }] }));
    this.callback(entries as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
  }
}

function Surfaces({ count }: { count: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} data-testid="surface" style={{ borderRadius: '12px', borderWidth: '1px' }}>
          <ContinuousCorners />
        </div>
      ))}
    </>
  );
}

afterEach(() => {
  DrivenResizeObserver.instances = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ContinuousCorners', () => {
  it('watches every surface with one ResizeObserver, and lets it go with the last one', () => {
    vi.stubGlobal('ResizeObserver', DrivenResizeObserver);
    const { unmount } = render(<Surfaces count={3} />);

    expect(DrivenResizeObserver.instances).toHaveLength(1);
    expect(DrivenResizeObserver.instances[0].observed.size).toBe(3);

    unmount();
    expect(DrivenResizeObserver.instances[0].observed.size).toBe(0);
  });

  it('reads every surface\'s CSS before it writes any outline, so a batch costs one style recalc', () => {
    vi.stubGlobal('ResizeObserver', DrivenResizeObserver);
    const { getAllByTestId } = render(<Surfaces count={3} />);
    const hosts = getAllByTestId('surface');

    const events: string[] = [];
    const read = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
      events.push('read');
      return read(element);
    });
    hosts.forEach((host) => {
      const write = host.style.setProperty.bind(host.style);
      vi.spyOn(host.style, 'setProperty').mockImplementation((...args) => {
        events.push('write');
        write(...args);
      });
    });

    DrivenResizeObserver.instances[0].resize(hosts);

    expect(events).toEqual(['read', 'read', 'read', 'write', 'write', 'write']);
    hosts.forEach((host) => expect(host.style.getPropertyValue('--corner-clip')).toMatch(/^path\('/));
  });
});
