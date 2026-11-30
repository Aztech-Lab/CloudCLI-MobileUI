import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { test } from 'vitest';

import { Shimmer } from '@/shared/ui';

/**
 * The shimmer's bright copy is drawn by CSS from `data-text` inside a hidden band
 * (index.css, "Shimmer"), so the label is in the DOM once: screen readers, find-in-page
 * and copying see it once, and the band copies exactly what is shown.
 */

test('the label is in the DOM once, and the band copies it for the sweep', () => {
  const { container } = render(<Shimmer className="font-medium">Analyzing…</Shimmer>);

  const label = screen.getByText('Analyzing…');
  assert.equal(label.getAttribute('data-slot'), 'shimmer');
  assert.equal(label.textContent, 'Analyzing…');
  assert.ok(label.classList.contains('font-medium'), 'keeps the caller\'s classes');

  const band = container.querySelector('.shimmer-band');
  assert.equal(band?.getAttribute('data-text'), 'Analyzing…');
  assert.equal(band?.closest('[aria-hidden]')?.parentElement, label, 'the band is hidden from assistive tech');
});
