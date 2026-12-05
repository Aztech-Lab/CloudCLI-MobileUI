// [local] Settings > MobileUI > Phone & navigation: the swipe gesture, the home screen and the composer toolbar layout.
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { COMPOSER_TOOLBARS, useMobileUiPreference, type ComposerToolbar } from '@/shared/mobileUiPreferences';
import MobileUiSettingRow, { MOBILEUI_SELECT_CLASS } from '@/modules/settings/tabs/mobileui-settings/MobileUiSettingRow';

const TOOLBAR_FALLBACK: Record<ComposerToolbar, string> = {
  standard: 'Standard (CloudCLI)',
  compact: 'Compact with ⋯ (MobileUI)',
  oneRow: 'One row (BP Night)',
};

export default function PhoneSection() {
  const { t } = useTranslation('mobileui');
  const [preferences, setPreference] = useMobileUiPreference();
  const swipeLabel = t('phone.swipeNavigation', { defaultValue: 'Swipe between tabs' });
  const recentsLabel = t('phone.homeRecents', { defaultValue: 'Recent conversations on the home screen' });
  const composerToolbarLabel = t('phone.composerToolbar.label', { defaultValue: 'Composer toolbar' });

  return (
    <SettingsSection title={t('sections.phone', { defaultValue: 'Phone & navigation' })}>
      <SettingsCard divided>
        <MobileUiSettingRow
          kind="toggle"
          label={swipeLabel}
          description={t('phone.swipeNavigationDescription', {
            defaultValue: 'On a phone, swipe left or right to switch workspace tabs; swiping back from the first tab opens the menu.',
          })}
        >
          <SettingsToggle
            checked={preferences.swipeNavigation}
            onChange={(value) => setPreference('swipeNavigation', value)}
            ariaLabel={swipeLabel}
          />
        </MobileUiSettingRow>
        <MobileUiSettingRow
          kind="toggle"
          label={recentsLabel}
          description={t('phone.homeRecentsDescription', {
            defaultValue: 'With no project open, list the latest conversations and their projects. Off: the original “choose a project” screen.',
          })}
        >
          <SettingsToggle
            checked={preferences.homeRecents}
            onChange={(value) => setPreference('homeRecents', value)}
            ariaLabel={recentsLabel}
          />
        </MobileUiSettingRow>
        <MobileUiSettingRow
          kind="control"
          label={composerToolbarLabel}
          description={t('phone.composerToolbar.description', {
            defaultValue: 'The buttons under the message box. Standard: every button, as in CloudCLI; it can wrap onto two rows. Compact: on a phone the commands list, scheduling, voice input and clear context move into a “⋯” menu. One row: the BP Night row on every screen, with scheduling and clear context in a “⋯” menu.',
          })}
        >
          <select
            value={preferences.composerToolbar}
            onChange={(event) => setPreference('composerToolbar', event.target.value as ComposerToolbar)}
            aria-label={composerToolbarLabel}
            className={MOBILEUI_SELECT_CLASS}
          >
            {COMPOSER_TOOLBARS.map((value) => (
              <option key={value} value={value}>
                {t(`phone.composerToolbar.${value}`, { defaultValue: TOOLBAR_FALLBACK[value] })}
              </option>
            ))}
          </select>
        </MobileUiSettingRow>
      </SettingsCard>
    </SettingsSection>
  );
}
