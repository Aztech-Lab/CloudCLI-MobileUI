import assert from 'node:assert/strict';

import { act, fireEvent, render } from '@testing-library/react';
import { test } from 'vitest';

import type { PermissionMode } from '@/shared/types';
import { i18n } from '@/modules/i18n';
import frChat from '@/modules/i18n/locales/fr/chat.json';
import zhCNChat from '@/modules/i18n/locales/zh-CN/chat.json';
import zhTWChat from '@/modules/i18n/locales/zh-TW/chat.json';
import ComposerPermissionMenu from '@/modules/chat/composer/ComposerPermissionMenu';

/**
 * The permission control used to be a bare icon, so nothing on screen said
 * which mode the next message would run in — plan mode included, which reads
 * as "nothing will be changed" and is the one users most need to see.
 */

const MODES = ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'] as const;

test('the composer names the mode the next message runs in', () => {
  const { getByRole } = render(
    <ComposerPermissionMenu
      permissionMode="plan"
      permissionModes={[...MODES]}
      onSelectPermissionMode={() => {}}
      providerLabel="Claude"
    />,
  );

  assert.match(getByRole('button').textContent ?? '', /Plan Mode/);
});

test('a screen reader hears the mode the button shows', () => {
  const { getByRole } = render(
    <ComposerPermissionMenu
      permissionMode="plan"
      permissionModes={[...MODES]}
      onSelectPermissionMode={() => {}}
      providerLabel="Claude"
    />,
  );

  assert.ok(getByRole('button', { name: /^Plan Mode/ }));
});

test('the default mode is named too', () => {
  const { getByRole } = render(
    <ComposerPermissionMenu
      permissionMode="default"
      permissionModes={[...MODES]}
      onSelectPermissionMode={() => {}}
      providerLabel="Claude"
    />,
  );

  assert.match(getByRole('button').textContent ?? '', /Default Mode/);
});

const renderMenu = (permissionMode: PermissionMode, permissionModes: PermissionMode[] = [...MODES]) =>
  render(
    <ComposerPermissionMenu
      permissionMode={permissionMode}
      permissionModes={permissionModes}
      onSelectPermissionMode={() => {}}
      providerLabel="Claude"
    />,
  );

test('every mode leads the accessible name, a mode with no translation by its id', () => {
  // A provider may report a mode this menu has no name for; it is named by its id.
  const unknownMode = 'dontAsk' as PermissionMode;
  const expected: Array<[PermissionMode, string]> = [
    ['default', 'Default Mode'],
    ['auto', 'Auto Mode'],
    ['acceptEdits', 'Accept Edits'],
    ['bypassPermissions', 'Bypass Permissions'],
    ['plan', 'Plan Mode'],
    ['approveForMe', 'Approve for me'],
    [unknownMode, 'dontAsk'],
  ];

  for (const [mode, name] of expected) {
    const { getByRole, unmount } = renderMenu(mode, [...MODES, 'approveForMe', unknownMode]);
    const trigger = getByRole('button', { name: new RegExp(`^${name}: `) });
    assert.equal(trigger.textContent, name);
    unmount();
  }
});

test('the trigger and the menu speak the user\'s language', async () => {
  await act(async () => {
    await i18n.changeLanguage('fr');
  });
  try {
    const { getByRole, getAllByRole } = renderMenu('plan');
    const trigger = getByRole('button');
    const heading = frChat.composer.permissionHeading.replace('{{provider}}', 'Claude');

    assert.equal(trigger.textContent, frChat.codex.modes.plan);
    assert.equal(
      trigger.getAttribute('aria-label'),
      frChat.composer.permissionTriggerLabel.replace('{{mode}}', frChat.codex.modes.plan).replace('{{heading}}', heading),
    );
    assert.match(trigger.getAttribute('aria-label') ?? '', /^Mode planification : /);

    fireEvent.click(trigger);
    const rows = getAllByRole('menuitemradio');
    assert.equal(rows.length, MODES.length);
    MODES.forEach((mode, index) => {
      assert.ok(rows[index].textContent?.startsWith(frChat.codex.modes[mode]), `${mode} row is in French`);
    });
    assert.equal(getByRole('menu').querySelector('[data-slot="composer-menu-scroll"]')?.lastElementChild?.textContent, frChat.composer.permissionCycleHint);
  } finally {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  }
});

test('the menu ends by saying Tab in the message box switches modes', () => {
  const { getByRole } = renderMenu('default');
  fireEvent.click(getByRole('button'));

  assert.equal(getByRole('menu').querySelector('[data-slot="composer-menu-scroll"]')?.lastElementChild?.textContent, 'Press Tab in the message box to switch modes');
});

const CODEX_MODES: PermissionMode[] = ['default', 'approveForMe', 'acceptEdits', 'bypassPermissions'];

test('Codex\'s "Approve for me" is listed with its own icon and an explanation', () => {
  const { getByRole, getAllByRole } = render(
    <ComposerPermissionMenu
      permissionMode="approveForMe"
      permissionModes={CODEX_MODES}
      onSelectPermissionMode={() => {}}
      providerLabel="Codex"
    />,
  );
  const trigger = getByRole('button', { name: /^Approve for me: / });
  // Its own appearance, not the question-mark icon an unknown mode falls back to.
  assert.ok(trigger.querySelector('svg.lucide-shield-check'));
  assert.match(trigger.className, /teal/);

  fireEvent.click(trigger);
  const rows = getAllByRole('menuitemradio');
  assert.deepEqual(
    rows.map((row) => row.textContent?.startsWith('Approve for me')),
    [false, true, false, false],
  );
  assert.match(rows[1].textContent ?? '', /automatic reviewer/);
});

test('"Approve for me" is translated into both Chinese locales', async () => {
  for (const [language, bundle] of [['zh-CN', zhCNChat], ['zh-TW', zhTWChat]] as const) {
    await act(async () => {
      await i18n.changeLanguage(language);
    });
    try {
      const { getByRole, unmount } = renderMenu('approveForMe', CODEX_MODES);
      fireEvent.click(getByRole('button'));
      const row = getByRole('menuitemradio', { checked: true });
      assert.ok(row.textContent?.startsWith(bundle.codex.modes.approveForMe), language);
      assert.ok(row.textContent?.includes(bundle.codex.descriptions.approveForMe), language);
      unmount();
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  }
});
