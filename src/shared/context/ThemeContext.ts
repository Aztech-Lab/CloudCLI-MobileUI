import { createContext, useContext } from 'react';

import type { AssistantBubbleStyle } from '@/shared/assistantBubble';
import type { ThemeMode } from '@/shared/types';

export type ThemeContextValue = {
  isDarkMode: boolean;
  toggleDarkMode: () => void;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  /** [local] How the agent's spoken replies are framed: off, translucent or solid. */
  assistantBubble: AssistantBubbleStyle;
  setAssistantBubble: (style: AssistantBubbleStyle) => void;
};

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
