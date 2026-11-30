import assert from 'node:assert/strict';
import test from 'node:test';

import { extractTaggedContent } from '@/shared/tagged-content.js';

test('returns the text inside the first pair of a tag', () => {
  const content = '<command-name>/model</command-name>\n<command-args>opus\nnow</command-args><command-args>x</command-args>';
  assert.equal(extractTaggedContent(content, 'command-name'), '/model');
  assert.equal(extractTaggedContent(content, 'command-args'), 'opus\nnow');
});

test('tells an absent tag from an empty one', () => {
  assert.equal(extractTaggedContent('<command-args></command-args>', 'command-args'), '');
  assert.equal(extractTaggedContent('<command-args>no end', 'command-args'), null);
  assert.equal(extractTaggedContent('plain text', 'command-message'), null);
});

test('matches the same way on every call', () => {
  const content = 'before <local-command-stdout>Set model to opus</local-command-stdout> after';
  for (let call = 0; call < 3; call += 1) {
    assert.equal(extractTaggedContent(content, 'local-command-stdout'), 'Set model to opus');
  }
});
