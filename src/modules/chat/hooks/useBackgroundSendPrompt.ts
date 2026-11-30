import { useCallback, useEffect, useRef, useState } from 'react';

import type { BackgroundSendChoice, BackgroundSendPrompt } from '@/shared/types';

/**
 * Sending over background work asks first. The composer renders the dialog from
 * `backgroundSendPrompt`; the submit awaits the user's choice through the
 * promise `askBeforeSendingOverBackgroundWork` returns.
 */
export function useBackgroundSendPrompt() {
  const [backgroundSendPrompt, setBackgroundSendPrompt] = useState<BackgroundSendPrompt | null>(null);
  const resolverRef = useRef<((choice: BackgroundSendChoice) => void) | null>(null);

  const askBeforeSendingOverBackgroundWork = useCallback(
    (work: string[], adoptRefused = false) => new Promise<BackgroundSendChoice>((resolve) => {
      // Only one prompt at a time: a stale one is answered "cancel".
      resolverRef.current?.('cancel');
      resolverRef.current = resolve;
      // [local] `adoptRefused`: the message came back from the server, which
      // could not add it to the running process.
      setBackgroundSendPrompt(adoptRefused ? { work, adoptRefused: true } : { work });
    }),
    [],
  );

  const resolveBackgroundSendPrompt = useCallback((choice: BackgroundSendChoice) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setBackgroundSendPrompt(null);
    resolve?.(choice);
  }, []);

  // An unmounted composer cannot answer; let the pending submit finish.
  useEffect(() => () => {
    resolverRef.current?.('cancel');
    resolverRef.current = null;
  }, []);

  return { backgroundSendPrompt, askBeforeSendingOverBackgroundWork, resolveBackgroundSendPrompt };
}
