import { describe, expect, it } from 'vitest';

import { pathTail } from '@/modules/sidebar/utils/pathTail';

// [local] A project row shows the end of its path by whole folders, never a folder cut in half.
describe('a project path in its sidebar row', () => {
  it('keeps the last two folders of a deep path', () => {
    expect(pathTail('/home/me/code/workspaces/smoke-app')).toBe('…/workspaces/smoke-app');
    expect(pathTail('C:\\Users\\me\\repos\\app')).toBe('…/repos/app');
  });

  it('shows a short path whole', () => {
    expect(pathTail('/srv/app')).toBe('/srv/app');
    expect(pathTail('app')).toBe('app');
  });
});
