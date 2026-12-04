import { createContext, useContext } from 'react';

import { STOCK_TRANSCRIPT_LAYOUT } from '@/themes/default';
import type { TranscriptLayout } from '@/themes/chromeLayout';

/**
 * How the active theme draws the transcript's messages (docs/fork/THEMING.md, "Theme data").
 * ChatInterface provides the theme's layout; anything rendered outside it (an exported
 * document, a bare render) draws the stock transcript.
 */
export const TranscriptLayoutContext = createContext<TranscriptLayout>(STOCK_TRANSCRIPT_LAYOUT);

export const useTranscriptLayout = (): TranscriptLayout => useContext(TranscriptLayoutContext);
