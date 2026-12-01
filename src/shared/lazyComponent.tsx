import { lazy, Suspense } from 'react';
import type { ComponentProps, ComponentType } from 'react';

/**
 * [local] Components whose code is a chunk of its own (docs/fork/LAUNCH.md).
 *
 * A module exports its heavy, off-first-screen component (a panel, a modal, the editor, the
 * terminal) through `lazyComponent` from its index, so nothing on the first screen pulls that
 * code into the main chunk. The component renders nothing while its chunk loads; each one is an
 * overlay or fills a box its parent sizes, so nothing moves when it appears.
 *
 * `preload: 'idle'` also queues the chunk for `preloadIdleComponents`, which main.tsx starts
 * once the app has launched: by the time a panel is opened its code is in memory, and it opens
 * as it did when it was part of the main chunk.
 */

type Loader<C> = () => Promise<{ default: C }>;

type LazyOptions = {
  /** `idle`: fetched once the app is idle after launch. `render`: only when first rendered. */
  preload: 'idle' | 'render';
};

const idleQueue: Array<() => Promise<unknown>> = [];

export function lazyComponent<C extends ComponentType<any>>(
  load: Loader<C>,
  { preload }: LazyOptions,
): ComponentType<ComponentProps<C>> {
  // One request however often it is asked for; a failed one may be tried again. A chunk of an
  // older build resolves to nothing while staleChunkReload reloads the page: the component then
  // keeps waiting, rendering nothing, instead of tripping the error boundary on its way out.
  let pending: ReturnType<Loader<C>> | null = null;
  const fetchChunk = () => {
    pending ??= load().then(
      (module) => module ?? new Promise<never>(() => undefined),
      (error: unknown) => {
        pending = null;
        throw error;
      },
    );
    return pending;
  };
  if (preload === 'idle') idleQueue.push(fetchChunk);

  const Lazy = lazy(fetchChunk);
  return function LazyComponent(props: ComponentProps<C>) {
    return (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    );
  };
}

const whenIdle = (task: () => void) => {
  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(task, { timeout: 2000 });
  else window.setTimeout(task, 200);
};

/** Fetches every `idle` chunk, one per idle period, so each evaluates in a task of its own. */
export function preloadIdleComponents(): void {
  const next = (index: number) => {
    if (index === idleQueue.length) return;
    whenIdle(() => {
      const advance = () => next(index + 1);
      void idleQueue[index]().then(advance, advance);
    });
  };
  next(0);
}
