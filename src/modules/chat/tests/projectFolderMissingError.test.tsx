import assert from 'node:assert/strict';

import { act, render } from '@testing-library/react';
import { test } from 'vitest';

import { i18n } from '@/modules/i18n';
import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { ChatMessage, NormalizedMessage } from '@/shared/types';

/**
 * [local] A session whose project folder is gone (an external drive that is
 * not mounted) is refused before any provider spawns. The server's error row
 * names the folder (`errorParams`), and reads in the user's language.
 */

const FOLDER = '/media/someone/Elements/project';

const refusal: NormalizedMessage = {
  id: 'project_folder_missing_1',
  sessionId: 'session-1',
  timestamp: '2026-11-27T12:00:00.000Z',
  provider: 'claude',
  kind: 'error',
  content: `Project folder ${FOLDER} not found. Is the drive mounted?`,
  errorCode: 'project_folder_missing',
  errorParams: { folder: FOLDER },
};

const renderRow = (message: ChatMessage) =>
  render(
    <UiPreferencesProvider>
      <MessageComponent message={message} prevMessage={null} createDiff={() => []} provider="claude" />
    </UiPreferencesProvider>,
  );

test('the missing-folder error names the folder in the user\'s language', async () => {
  const [row] = normalizedToChatMessages([refusal]);
  assert.ok(row);
  const english = renderRow(row);
  assert.ok(english.container.textContent?.includes(`Project folder ${FOLDER} not found. Is the drive mounted?`));
  english.unmount();

  await act(async () => {
    await i18n.changeLanguage('zh-CN');
  });
  try {
    const chinese = renderRow(row);
    assert.ok(chinese.container.textContent?.includes(`找不到项目文件夹 ${FOLDER}。驱动器是否已挂载？`));
    chinese.unmount();
  } finally {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  }
});
