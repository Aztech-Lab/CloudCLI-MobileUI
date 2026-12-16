import { I18nextProvider } from 'react-i18next';

import { i18n } from '@/modules/i18n';
import type { ChatMessage, DiffLine, LLMProvider, Project } from '@/shared/types';
import { TranscriptRenderContext } from '@/modules/chat/context/TranscriptRenderContext';
import { TranscriptItemView } from '@/modules/chat/transcript/TranscriptItemView';
import { transcriptRowKeys } from '@/modules/chat/utils/messageKeys';
import { projectTranscript } from '@/modules/chat/utils/transcriptTurns';

type TranscriptExportDocumentProps = {
  messages: ChatMessage[];
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  provider: LLMProvider | string;
  selectedProject?: Project | null;
};

/**
 * The transcript, rendered for a document instead of a screen.
 *
 * It deliberately mounts the same items (`TranscriptItemView`: messages,
 * activities and turn ends) the chat pane uses. Every previous export was a second formatter that
 * only knew about `msg.type`, which is why tool calls — the bulk of an agent
 * transcript — came out as empty sections. Rendering the real components means
 * the export cannot fall behind the UI: a new tool renderer appears in it for
 * free.
 *
 * Rendered by `buildTranscriptHtml` through `renderToStaticMarkup`, so there
 * are no effects and no interactivity — anything the components hide behind
 * open state is force-shown via `TranscriptRenderContext`.
 */
export function TranscriptExportDocument({
  messages,
  createDiff,
  provider,
  selectedProject,
}: TranscriptExportDocumentProps) {
  // Thinking blocks are included: an export is a record of what happened, and
  // the on-screen toggle is about noise in a live conversation. Every turn of a
  // saved transcript is finished.
  const items = projectTranscript(messages, { showThinking: true, isProcessing: false });
  const keys = transcriptRowKeys(items);

  return (
    <I18nextProvider i18n={i18n}>
      <TranscriptRenderContext.Provider value={{ isExporting: true }}>
        <div className="chat-export-transcript">
          {items.map((item, index) => (
            <TranscriptItemView
              key={keys[index]}
              item={item}
              createDiff={createDiff}
              showRawParameters={false}
              showThinking
              selectedProject={selectedProject}
              provider={provider}
            />
          ))}
        </div>
      </TranscriptRenderContext.Provider>
    </I18nextProvider>
  );
}
