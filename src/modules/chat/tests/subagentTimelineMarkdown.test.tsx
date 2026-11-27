import { expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { SubagentTimeline } from '@/modules/chat/tools/SubagentTimeline';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';

/**
 * An agent's own narration — its final report most of all — is markdown, and
 * reads as it does in the main thread rather than as raw backticks and dashes.
 */
it('renders an agent\'s prose as markdown', () => {
  const markup = renderToStaticMarkup(
    React.createElement(SubagentTimeline, {
      activity: [{ kind: 'text', content: 'Three files:\n\n- `a.txt`: 1 line\n- `b.txt`: 2 lines' }],
      createDiff: createCachedDiffCalculator(),
    }),
  );

  expect(markup).toContain('<code');
  expect(markup).toContain('<li');
  expect(markup).not.toContain('`a.txt`');
});
