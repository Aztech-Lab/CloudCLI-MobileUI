import { render } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import '@/modules/i18n';
import { TranscriptLayoutContext } from '@/modules/chat/context/TranscriptLayoutContext';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import SidebarFooter from '@/modules/sidebar/SidebarFooter';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { ChatMessage } from '@/shared/types';
import type { TranscriptLayout } from '@/themes/chromeLayout';

/**
 * [local] What a theme leaves out of the sidebar and the transcript is data
 * (docs/fork/THEMING.md, "Theme data"): the parts are not drawn, rather than drawn and
 * hidden by the theme's stylesheet.
 */

const t = ((key: string) => key) as unknown as TFunction;

const renderFooter = (projectLinks: boolean) => render(
  <SidebarFooter
    updateAvailable={false}
    restartRequired={false}
    releaseInfo={null}
    latestVersion={null}
    currentVersion="0.0.0-test"
    onShowVersionModal={() => {}}
    onShowSettings={() => {}}
    projectLinks={projectLinks}
    t={t}
  />,
);

const user: ChatMessage = { id: 'u1', type: 'user', content: 'Stream the rows.', timestamp: '2026-11-28T14:00:00.000Z' };
const reply: ChatMessage = { id: 'a1', type: 'assistant', content: 'Done.', timestamp: '2026-11-28T14:00:06.000Z' };

const renderTranscript = (layout: TranscriptLayout) => render(
  <UiPreferencesProvider>
    <TranscriptLayoutContext.Provider value={layout}>
      <MessageComponent message={user} prevMessage={null} createDiff={() => []} provider="claude" />
      <MessageComponent message={reply} prevMessage={user} createDiff={() => []} provider="claude" />
    </TranscriptLayoutContext.Provider>
  </UiPreferencesProvider>,
);

describe('sidebar layout', () => {
  it('draws the project links and the version line only when the theme shows them', () => {
    expect(renderFooter(true).container.querySelectorAll('a')).not.toHaveLength(0);
    const { container } = renderFooter(false);
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).not.toContain('0.0.0-test');
  });
});

describe('transcript layout', () => {
  // The agent's prose carries no speaker label in any theme (docs/fork/LAYOUT.md, "Transcript
  // grammar"): it is told apart by its place, and its model is named at the turn end.
  it('draws your avatar only when the theme shows avatars, and no speaker label on the reply', () => {
    const avatars = (container: HTMLElement) => container.querySelectorAll('.chat-message .rounded-full.h-8');
    expect(avatars(renderTranscript({ avatars: true }).container)).toHaveLength(1);
    const { container } = renderTranscript({ avatars: false });
    expect(avatars(container)).toHaveLength(0);
    expect(container.querySelector('[data-slot="message-author"]')).toBeNull();
  });
});
