import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyAssistantBubble,
  ASSISTANT_BUBBLE_ATTRIBUTE,
  ASSISTANT_BUBBLE_STYLES,
  isAssistantBubbleStyle,
  readStoredAssistantBubble,
} from '@/shared/assistantBubble';
import { useTheme } from '@/shared/context/ThemeContext';
import { ThemeProvider } from '@/shared/context/ThemeProvider';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * [local] The agent-bubble style is the `assistantBubble` user preference, applied
 * as `data-assistant-bubble` on <html>. The stock style (solid) must leave the
 * document attribute-free; unset and unknown values fall back to the active
 * theme's style (its definition's `assistantBubble`). Most tests run under the
 * stock theme.
 */

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(ThemeProvider, null, children);

const attribute = () => document.documentElement.getAttribute(ASSISTANT_BUBBLE_ATTRIBUTE);

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  writeUserPreference('skin', 'default');
  document.documentElement.removeAttribute(ASSISTANT_BUBBLE_ATTRIBUTE);
});

afterEach(() => {
  document.documentElement.removeAttribute(ASSISTANT_BUBBLE_ATTRIBUTE);
});

describe('assistant bubble styles', () => {
  it('knows off, translucent and solid, nothing else', () => {
    expect(ASSISTANT_BUBBLE_STYLES).toEqual(['off', 'translucent', 'solid']);
    expect(isAssistantBubbleStyle('translucent')).toBe(true);
    expect(isAssistantBubbleStyle('glass')).toBe(false);
    expect(isAssistantBubbleStyle(undefined)).toBe(false);
  });

  it('reads the stored style and falls back to solid for anything unknown', () => {
    expect(readStoredAssistantBubble()).toBe('solid');
    writeUserPreference('assistantBubble', 'off');
    expect(readStoredAssistantBubble()).toBe('off');
    writeUserPreference('assistantBubble', 'from-a-newer-client');
    expect(readStoredAssistantBubble()).toBe('solid');
  });

  it('falls back to the theme\'s style: none for BP Night, which is the default theme', () => {
    writeUserPreference('skin', 'bp-night');
    expect(readStoredAssistantBubble()).toBe('off');
    writeUserPreference('assistantBubble', 'from-a-newer-client');
    expect(readStoredAssistantBubble()).toBe('off');
    writeUserPreference('assistantBubble', 'solid');
    expect(readStoredAssistantBubble()).toBe('solid');

    resetUserPreferences();
    expect(readStoredAssistantBubble()).toBe('off');
  });

  it('applies the style as a document attribute and removes it for solid', () => {
    applyAssistantBubble('translucent');
    expect(attribute()).toBe('translucent');
    applyAssistantBubble('solid');
    expect(attribute()).toBeNull();
  });
});

describe('ThemeProvider', () => {
  it('starts from the stored style and applies it', () => {
    writeUserPreference('assistantBubble', 'off');
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.assistantBubble).toBe('off');
    expect(attribute()).toBe('off');
  });

  it('writes an explicit choice and applies it', () => {
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(attribute()).toBeNull();
    act(() => result.current.setAssistantBubble('translucent'));
    expect(result.current.assistantBubble).toBe('translucent');
    expect(attribute()).toBe('translucent');
    expect(readUserPreference('assistantBubble', null)).toBe('translucent');
    act(() => result.current.setAssistantBubble('solid'));
    expect(attribute()).toBeNull();
  });

  it('follows a skin change while the user has not chosen a style', () => {
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.assistantBubble).toBe('solid');
    act(() => writeUserPreference('skin', 'bp-night'));
    expect(result.current.assistantBubble).toBe('off');
    expect(attribute()).toBe('off');
    expect(readUserPreference('assistantBubble', null)).toBeNull();
  });

  it('follows a value that arrives from the store without writing it back', () => {
    const { result } = renderHook(() => useTheme(), { wrapper });
    act(() => writeUserPreference('assistantBubble', 'off'));
    expect(result.current.assistantBubble).toBe('off');
    expect(attribute()).toBe('off');
  });
});
