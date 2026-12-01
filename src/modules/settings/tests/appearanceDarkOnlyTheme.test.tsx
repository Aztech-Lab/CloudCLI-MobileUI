import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import '@/modules/i18n';
import AppearanceSettingsTab from '@/modules/settings/tabs/AppearanceSettingsTab';
import { SkinProvider } from '@/shared/context/SkinProvider';
import { ThemeProvider } from '@/shared/context/ThemeProvider';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import { resetUserPreferences, writeUserPreference } from '@/shared/userSettings';
import { THEMES } from '@/themes/registry';

/**
 * [local] Settings › Appearance offers the registered themes in registry order,
 * and under a dark-only theme replaces the light/dark control with a note.
 */

const noop = () => {};

const Providers = ({ children }: { children: ReactNode }) => (
  <ThemeProvider>
    <SkinProvider>
      <UiPreferencesProvider>{children}</UiPreferencesProvider>
    </SkinProvider>
  </ThemeProvider>
);

const renderTab = () => render(
  <AppearanceSettingsTab
    projectSortOrder="name"
    onProjectSortOrderChange={noop}
    codeEditorSettings={{ wordWrap: false, showMinimap: false, lineNumbers: true, fontSize: '14' }}
    onCodeEditorWordWrapChange={noop}
    onCodeEditorShowMinimapChange={noop}
    onCodeEditorLineNumbersChange={noop}
    onCodeEditorFontSizeChange={noop}
  />,
  { wrapper: Providers },
);

const lightDarkSelect = () => screen.queryByRole('combobox', { name: 'Theme' });

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
});

describe('Settings › Appearance themes', () => {
  it('lists the registered themes in registry order, by their labels', () => {
    renderTab();
    const picker = screen.getByRole('combobox', { name: 'Skin' }) as HTMLSelectElement;
    expect([...picker.options].map((option) => option.value)).toEqual(THEMES.map((theme) => theme.id));
    expect([...picker.options].map((option) => option.text)).toEqual(['BP Night', 'Volt', 'Original', 'OTSR', 'Aztecan']);
  });

  it('shows a note instead of the light/dark control under BP Night', () => {
    renderTab();
    expect(lightDarkSelect()).toBeNull();
    expect(screen.getByText('BP Night is dark only')).toBeTruthy();
  });

  it('names Volt in the note under Volt, also dark only', () => {
    writeUserPreference('skin', 'volt');
    renderTab();
    expect(lightDarkSelect()).toBeNull();
    expect(screen.getByText('Volt is dark only')).toBeTruthy();
  });

  it('shows the light/dark control under a theme with a light look, and hides it again for BP Night', () => {
    writeUserPreference('skin', 'otsr');
    renderTab();
    expect(lightDarkSelect()).not.toBeNull();
    expect(screen.queryByText('BP Night is dark only')).toBeNull();

    act(() => writeUserPreference('skin', 'bp-night'));
    expect(lightDarkSelect()).toBeNull();
  });
});
