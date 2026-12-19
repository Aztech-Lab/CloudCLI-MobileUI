import assert from 'node:assert/strict';
import test from 'node:test';

import { parseTranscriptLine } from '@/modules/providers/services/session-conversations-search.service.js';

test('search reads only object lines from a transcript', () => {
  assert.deepEqual(parseTranscriptLine('{"type":"user","sessionId":"s"}'), { type: 'user', sessionId: 's' });
  // A bare null used to come back as a row, and reading its fields threw away the whole file's matches.
  for (const line of ['null', '5', '"text"', '[1]', '   ', '{broken']) {
    assert.equal(parseTranscriptLine(line), undefined, line);
  }
});
