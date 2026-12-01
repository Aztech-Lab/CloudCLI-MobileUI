import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { test } from 'vitest';

import { Shimmer } from '@/shared/ui';

/**
 * The shimmer breathes by opacity alone (index.css, "Shimmer"), so the label is one element
 * holding its text and nothing else: no second copy that could fall out of line with it.
 */

test('the label is one element with its text and no copy of it', () => {
  const { container } = render(<Shimmer className="font-medium">Analyzing…</Shimmer>);

  const label = screen.getByText('Analyzing…');
  assert.equal(label.getAttribute('data-slot'), 'shimmer');
  assert.ok(label.classList.contains('shimmer'), 'the breathing class');
  assert.ok(label.classList.contains('font-medium'), 'keeps the caller\'s classes');
  assert.equal(label.children.length, 0, 'no child elements: the text is drawn once');
  assert.equal(container.textContent, 'Analyzing…');
});
