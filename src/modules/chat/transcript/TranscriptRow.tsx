import { memo } from 'react';

import type { LazyRowObserver } from '@/modules/chat/hooks/useLazyRowObserver';
import LazyMessageRow from '@/modules/chat/transcript/LazyMessageRow';
import { TranscriptItemView } from '@/modules/chat/transcript/TranscriptItemView';
import type { TranscriptItemViewProps } from '@/modules/chat/transcript/TranscriptItemView';
import { visitItem } from '@/modules/chat/utils/transcriptTurns';
import type { ItemHandlers } from '@/modules/chat/utils/transcriptTurns';

type TranscriptRowProps = TranscriptItemViewProps & {
  lazyRows: LazyRowObserver | null;
  /** Mount the content on the first commit (rows near the tail), so the first scroll to the bottom measures real heights. */
  initiallyNearViewport: boolean;
};

/** The row box's own classes: what the list's spacing between rows should be for this item. */
const ROW_CLASSES: ItemHandlers<string | undefined> = {
  // A side question's answer is the bottom half of the aside its question row starts.
  message: ({ message }) => (message.sideQuestion && message.type === 'assistant' ? '!mt-0' : undefined),
  activity: () => undefined,
  // The turn end reads as the close of the reply above it.
  'turn-end': () => '!mt-1.5',
};

/**
 * One row of the transcript: a lazily mounted box holding a message, an
 * activity or a turn end.
 *
 * Memoized as a whole. Every prop is a row's own item (which the projection
 * reuses while its rows are unchanged) or a pane-wide value that keeps its
 * identity across a stream tick, so a tick re-renders only the rows it
 * changed. Building the row inline in the pane handed LazyMessageRow fresh
 * `children` on every tick, which re-rendered every loaded row.
 */
function TranscriptRow({ lazyRows, initiallyNearViewport, ...view }: TranscriptRowProps) {
  return (
    <LazyMessageRow
      lazyRows={lazyRows}
      timestamp={view.item.timestamp}
      initiallyNearViewport={initiallyNearViewport}
      className={visitItem(view.item, ROW_CLASSES)}
    >
      <TranscriptItemView {...view} />
    </LazyMessageRow>
  );
}

export default memo(TranscriptRow);
