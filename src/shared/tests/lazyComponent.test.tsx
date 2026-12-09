import { act, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { lazyComponent } from '@/shared/lazyComponent';

function Greeting({ name }: { name: string }) {
  return <p>hello {name}</p>;
}

/** A chunk that resolves when the test says so. */
const deferredChunk = () => {
  let arrive!: () => void;
  const chunk = new Promise<{ default: typeof Greeting }>((resolve) => {
    arrive = () => resolve({ default: Greeting });
  });
  return { load: () => chunk, arrive: () => act(async () => arrive()) };
};

describe('lazyComponent', () => {
  it('shows the fallback with the same props until the chunk arrives', async () => {
    const chunk = deferredChunk();
    const Lazy = lazyComponent(chunk.load, { preload: 'render', fallback: ({ name }) => <p>plain {name}</p> });

    render(<Lazy name="ada" />);
    expect(screen.getByText('plain ada')).toBeTruthy();

    await chunk.arrive();
    expect(screen.getByText('hello ada')).toBeTruthy();
  });

  it('renders nothing while loading when it has no fallback', () => {
    const Lazy = lazyComponent(deferredChunk().load, { preload: 'render' });
    const { container } = render(<Lazy name="ada" />);
    expect(container.innerHTML).toBe('');
  });

  it('renders to static markup at once after load(), as the transcript export needs', async () => {
    const Lazy = lazyComponent(async () => ({ default: Greeting }), { preload: 'render', fallback: () => <p>plain</p> });
    await Lazy.load();
    expect(renderToStaticMarkup(<Lazy name="ada" />)).toBe('<p>hello ada</p>');
  });
});
