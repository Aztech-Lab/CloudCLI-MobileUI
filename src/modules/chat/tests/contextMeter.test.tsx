import { describe, expect, it } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import '@/modules/i18n';
import { ContextMeter } from '@/modules/chat/transcript/ContextMeter';

const budget = { used: 84_200, total: 200_000, inputTokens: 2_300, outputTokens: 1_200, cacheReadTokens: 80_100, cacheCreationTokens: 1_800 };

describe('the context meter', () => {
  it('shows nothing without a reading', () => {
    const { container } = render(<ContextMeter budget={null} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows the share of the window on the ring, and what fills it once tapped', () => {
    const { container } = render(<ContextMeter budget={budget} />);
    const meter = screen.getByRole('button', { name: /42%/ });
    expect(meter.getAttribute('data-level')).toBe('normal');
    expect(meter.textContent).toBe('42');
    expect(container.querySelector('[data-slot="context-meter-panel"]')).toBeNull();

    fireEvent.click(meter);
    const panel = container.querySelector('[data-slot="context-meter-panel"]');
    expect(meter.getAttribute('aria-expanded')).toBe('true');
    expect(panel?.textContent).toContain('84k / 200k');
    expect(panel?.textContent).toContain('116k left');
    expect([...panel!.querySelectorAll('dd')].map((cell) => cell.textContent)).toEqual(['80k', '1.8k', '2.3k', '1.2k']);
  });

  it('closes on Escape and on a tap outside', () => {
    const { container } = render(<><ContextMeter budget={budget} /><p>outside</p></>);
    const meter = screen.getByRole('button', { name: /42%/ });
    const panel = () => container.querySelector('[data-slot="context-meter-panel"]');

    fireEvent.click(meter);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(panel()).toBeNull();

    fireEvent.click(meter);
    fireEvent.pointerDown(screen.getByText('outside'));
    expect(panel()).toBeNull();
  });

  it('takes the accent level from 80%', () => {
    render(<ContextMeter budget={{ used: 172_000, total: 200_000 }} />);
    expect(screen.getByRole('button', { name: /86%/ }).getAttribute('data-level')).toBe('high');
  });

  it('says where the session auto-compacts when the CLI stated it, and nothing of it otherwise', () => {
    const { container } = render(<ContextMeter budget={{ used: 83_500, total: 167_000, window: 200_000, compactsAt: 167_000 }} />);
    fireEvent.click(screen.getByRole('button', { name: /50%/ }));
    expect(container.querySelector('[data-slot="context-meter-compaction"]')?.textContent).toBe('Auto-compacts at 167k · window 200k');
  });

  it('names no compaction point for a provider that states none', () => {
    const { container } = render(<ContextMeter budget={budget} />);
    fireEvent.click(screen.getByRole('button', { name: /42%/ }));
    expect(container.querySelector('[data-slot="context-meter-compaction"]')).toBeNull();
  });
});
