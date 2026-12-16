import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { CODE_EDITOR_DEFAULTS } from '@/shared/constants';

/**
 * The regression was in useSettingsController itself: an effect keyed on the
 * settings object wrote all four codeEditor* values, and it ran on mount.
 * Opening the dialog on any tab therefore materialized the settings module's
 * own defaults over the editor's, changing the font size of anyone who had
 * never set one. Testing the storage helpers alone cannot catch that, so this
 * drives the hook.
 *
 * The four values are one server-backed `codeEditorSettings` preference now, so
 * a stray write is worse than it was: it would follow the user to every device.
 */

/**
 * The notification-preference loads still in flight. A test that ends before its load lands would
 * let the hook set state after the DOM is torn down, so each test waits for them (afterEach).
 */
const inFlight = vi.hoisted(() => [] as Promise<unknown>[]);

vi.mock('@/shared/api', () => {
  const ok = async () => new Response('{}', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

  return {
    api: {
      settings: {
        // A network round trip, as in the app: the load lands in two renders (the stored values,
        // then the server's notification preferences), which is what let the open trigger a save.
        notificationPreferences: () => {
          const load = new Promise((resolve) => setTimeout(() => resolve({ ok: false }), 50));
          inFlight.push(load);
          return load;
        },
        saveNotificationPreferences: () => Promise.resolve({ ok: true, json: async () => ({}) }),
      },
      user: {
        preferences: async () => new Response(JSON.stringify({ preferences: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
        savePreferences: ok,
        drafts: ok,
        saveDraft: ok,
        deleteDraft: ok,
      },
    },
  };
});

// These mocks must return stable identities: the hook's open-effect depends on
// the functions they expose, so fresh ones each render would re-run it forever.
vi.mock('@/shared/context/ThemeContext', () => {
  const theme = { isDarkMode: false, toggleDarkMode: () => undefined };
  return { useTheme: () => theme };
});

vi.mock('@/modules/provider-auth', () => {
  const authStatus = {
    providerAuthStatus: {},
    checkProviderAuthStatus: () => Promise.resolve({ authenticated: false }),
    refreshProviderAuthStatuses: () => Promise.resolve(),
  };
  return { useProviderAuthStatus: () => authStatus };
});

/** The single localStorage blob the preference store mirrors the server into. */
const MIRROR_STORAGE_KEY = 'user-preferences';

/**
 * Seeds the store the way a returning user's browser already holds it: the
 * mirror is read once, when the module loads, so this has to happen before the
 * controller is imported.
 */
const seedPreferences = (preferences: Record<string, unknown>) => {
  localStorage.setItem(MIRROR_STORAGE_KEY, JSON.stringify(preferences));
};

const storedCodeEditorSettings = (): Record<string, unknown> | undefined => {
  const raw = localStorage.getItem(MIRROR_STORAGE_KEY);
  if (raw === null) {
    return undefined;
  }

  return (JSON.parse(raw) as { codeEditorSettings?: Record<string, unknown> }).codeEditorSettings;
};

/**
 * Pulled from the same dynamic import as the controller: `vi.resetModules()`
 * gives each test its own module graph, so a statically imported copy of the
 * store would be a different instance from the one the hook writes to.
 */
const loadPreferenceStore = () => import('@/shared/userSettings');

const renderSettings = async () => {
  const { useSettingsController } = await import(
    '@/modules/settings/hooks/useSettingsController'
  );
  return renderHook(() => useSettingsController({ isOpen: true, initialTab: 'appearance' }));
};

beforeEach(() => {
  // A fresh module graph per test, so the seeded mirror above is what the
  // preference store picks up when the controller pulls it in.
  vi.resetModules();
  localStorage.clear();
});

afterEach(async () => {
  // Let the loads land, and the hook's state updates after them, while the DOM is still up.
  await act(() => Promise.all(inFlight.splice(0)));
  vi.resetModules();
});

test('opening settings writes no code-editor preference for a user who never set one', async () => {
  const { result } = await renderSettings();

  await waitFor(() => {
    assert.ok(result.current.codeEditorSettings);
  });

  assert.equal(
    storedCodeEditorSettings(),
    undefined,
    'merely opening the dialog must not materialize code-editor defaults',
  );
});

test('opening settings does not change a font size the user already chose', async () => {
  seedPreferences({ codeEditorSettings: { fontSize: '16' } });

  const { result } = await renderSettings();
  await waitFor(() => {
    assert.equal(result.current.codeEditorSettings.fontSize, '16');
  });

  assert.deepEqual(
    storedCodeEditorSettings(),
    { fontSize: '16' },
    'opening the dialog must not rewrite the stored settings',
  );
});

test('changing a setting writes all four values and notifies the editor once', async () => {
  const { result } = await renderSettings();
  await waitFor(() => {
    assert.ok(result.current.updateCodeEditorSetting);
  });

  // The editor is woken by the preference store, which notifies synchronously
  // in the writing tab too — that is what replaced the same-tab
  // `codeEditorSettingsChanged` event this used to count.
  const { subscribeToUserPreferences } = await loadPreferenceStore();
  let notifications = 0;
  const unsubscribe = subscribeToUserPreferences(() => {
    notifications += 1;
  });

  act(() => {
    result.current.updateCodeEditorSetting('fontSize', '18');
  });

  unsubscribe();

  assert.deepEqual(
    storedCodeEditorSettings(),
    {
      wordWrap: CODE_EDITOR_DEFAULTS.wordWrap,
      showMinimap: CODE_EDITOR_DEFAULTS.showMinimap,
      lineNumbers: CODE_EDITOR_DEFAULTS.lineNumbers,
      fontSize: '18',
    },
    'all four values are written together',
  );
  assert.equal(notifications, 1);
  assert.equal(result.current.codeEditorSettings.fontSize, '18');
});

test('a second change keeps the earlier one', async () => {
  const { result } = await renderSettings();
  await waitFor(() => {
    assert.ok(result.current.updateCodeEditorSetting);
  });

  act(() => {
    result.current.updateCodeEditorSetting('fontSize', '18');
  });
  act(() => {
    result.current.updateCodeEditorSetting('wordWrap', true);
  });

  assert.equal(storedCodeEditorSettings()?.fontSize, '18');
  assert.equal(storedCodeEditorSettings()?.wordWrap, true);
});

test('two edits in one batch both survive', async () => {
  // The merge base is the preference store, not the rendered state, so the
  // second call in a batch cannot write a pre-first-edit snapshot back over the
  // first.
  const { result } = await renderSettings();

  act(() => {
    result.current.updateCodeEditorSetting('fontSize', '20');
    result.current.updateCodeEditorSetting('wordWrap', true);
  });

  await waitFor(() => {
    assert.equal(storedCodeEditorSettings()?.fontSize, '20');
  });
  assert.equal(storedCodeEditorSettings()?.wordWrap, true);
  assert.equal(result.current.codeEditorSettings.fontSize, '20');
  assert.equal(result.current.codeEditorSettings.wordWrap, true);
});

// [local] Settings > MobileUI and Settings > Server are tabs of their own, reachable by name.
for (const tab of ['mobileui', 'server'] as const) {
  test(`a request for the ${tab} tab opens it`, async () => {
    const { useSettingsController } = await import('@/modules/settings/hooks/useSettingsController');
    const { result } = renderHook(() => useSettingsController({ isOpen: true, initialTab: tab }));
    await waitFor(() => {
      assert.equal(result.current.activeTab, tab);
    });
  });
}

// [local] The auto-save effect is keyed on saveSettings, which the load on open changes too; a
// skip-the-first-run flag let that change through, so opening the dialog rewrote every key and
// flashed "Settings saved successfully!". Only an edit through the returned setters saves.
const storedPreference = (key: string): unknown => {
  const raw = localStorage.getItem(MIRROR_STORAGE_KEY);
  return raw === null ? undefined : (JSON.parse(raw) as Record<string, unknown>)[key];
};

test('opening settings saves nothing and shows no saved status', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    // Mounted closed and then opened, as the app keeps the dialog mounted.
    const { useSettingsController } = await import('@/modules/settings/hooks/useSettingsController');
    const { result, rerender } = renderHook(
      ({ isOpen }) => useSettingsController({ isOpen, initialTab: 'agents' }),
      { initialProps: { isOpen: false } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    rerender({ isOpen: true });
    // Two steps: the load's second half lands in the first, a save it scheduled would fire in the second.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    assert.equal(result.current.saveStatus, null);
    assert.equal(storedPreference('projectSortOrder'), undefined);
    assert.equal(storedPreference('claudePermissions'), undefined);
  } finally {
    vi.useRealTimers();
  }
});

test('an edit is saved after the debounce and reports success', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { result } = await renderSettings();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    act(() => {
      result.current.setProjectSortOrder('date');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });

    assert.equal(storedPreference('projectSortOrder'), 'date');
    assert.equal(result.current.saveStatus, 'success');
  } finally {
    vi.useRealTimers();
  }
});
