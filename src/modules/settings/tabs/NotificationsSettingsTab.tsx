import { BellOff, BellRing, Loader2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import NotificationWebhookCard from '@/modules/settings/tabs/NotificationWebhookCard';
import { Button } from '@/shared/ui';
import { playChatCompletionSound } from '@/shared/utils';
import type { NotificationPreferencesState } from '@/shared/types';

type NotificationsSettingsTabProps = {
  notificationPreferences: NotificationPreferencesState;
  onNotificationPreferencesChange: (value: NotificationPreferencesState) => void;
  pushPermission: NotificationPermission | 'unsupported';
  isPushSubscribed: boolean;
  isPushLoading: boolean;
  onEnablePush: () => void;
  onDisablePush: () => void;
  isDesktop?: boolean;
  desktopNotifications?: {
    enabled: boolean;
    supported: boolean;
    connectedCount?: number;
    targetCount?: number;
    lastError?: string | null;
  } | null;
  onEnableDesktopNotifications?: () => void;
  onDisableDesktopNotifications?: () => void;
};

type EventKey = keyof NotificationPreferencesState['events'];

const EVENT_KEYS: EventKey[] = ['actionRequired', 'stop', 'error'];

/** The enable/disable button of a delivery channel: filled to switch on, outlined to switch off. */
function ChannelButton({ on, loading = false, label, onClick }: {
  on: boolean;
  loading?: boolean;
  label: string;
  onClick: () => void;
}) {
  const Icon = loading ? Loader2 : on ? BellOff : BellRing;
  return (
    <Button type="button" size="sm" variant={on ? 'outline' : 'default'} disabled={loading} onClick={onClick}>
      <Icon className={loading ? 'animate-spin' : undefined} />
      {label}
    </Button>
  );
}

/** Rendered by Settings for the "notifications" tab, covering notification channels and events. */
export default function NotificationsSettingsTab({
  notificationPreferences,
  onNotificationPreferencesChange,
  pushPermission,
  isPushSubscribed,
  isPushLoading,
  onEnablePush,
  onDisablePush,
  isDesktop = false,
  desktopNotifications = null,
  onEnableDesktopNotifications,
  onDisableDesktopNotifications,
}: NotificationsSettingsTabProps) {
  const { t } = useTranslation('settings');

  const setSound = (sound: boolean) =>
    onNotificationPreferencesChange({
      ...notificationPreferences,
      channels: { ...notificationPreferences.channels, sound },
    });

  const setEvent = (key: EventKey, value: boolean) =>
    onNotificationPreferencesChange({
      ...notificationPreferences,
      events: { ...notificationPreferences.events, [key]: value },
    });

  const desktopSupported = desktopNotifications?.supported !== false;
  const desktopEnabled = Boolean(desktopNotifications?.enabled);
  const pushAvailable = pushPermission !== 'unsupported' && pushPermission !== 'denied';

  const pushStatus = !pushAvailable
    ? t(`notifications.webPush.${pushPermission}`)
    : isPushSubscribed ? t('notifications.webPush.enabled') : undefined;

  const channelRow = isDesktop ? (
    <>
      <SettingsRow
        label={t('notifications.desktop.title')}
        description={
          !desktopSupported
            ? t('notifications.desktop.unsupported')
            : desktopEnabled ? t('notifications.desktop.enabled') : undefined
        }
      >
        {desktopSupported && (
          <ChannelButton
            on={desktopEnabled}
            label={desktopEnabled ? t('notifications.desktop.disable') : t('notifications.desktop.enable')}
            onClick={() => (desktopEnabled ? onDisableDesktopNotifications : onEnableDesktopNotifications)?.()}
          />
        )}
      </SettingsRow>
      {desktopNotifications?.lastError && (
        <p className="px-4 py-3 text-sm text-destructive">{desktopNotifications.lastError}</p>
      )}
    </>
  ) : (
    <SettingsRow label={t('notifications.webPush.title')} description={pushStatus}>
      {pushAvailable && (
        <ChannelButton
          on={isPushSubscribed}
          loading={isPushLoading}
          label={
            isPushLoading
              ? t('notifications.webPush.loading')
              : isPushSubscribed ? t('notifications.webPush.disable') : t('notifications.webPush.enable')
          }
          onClick={isPushSubscribed ? onDisablePush : onEnablePush}
        />
      )}
    </SettingsRow>
  );

  return (
    <div className="space-y-8">
      <SettingsSection title={t('notifications.title')} description={t('notifications.description')}>
        <SettingsCard divided>
          {channelRow}
          <SettingsRow label={t('notifications.sound.title')} description={t('notifications.sound.description')}>
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void playChatCompletionSound({ force: true });
                }}
              >
                <Play />
                {t('notifications.sound.test')}
              </Button>
              <SettingsToggle
                checked={notificationPreferences.channels.sound}
                onChange={setSound}
                ariaLabel={t('notifications.sound.title')}
              />
            </div>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('notifications.events.title')}>
        <SettingsCard divided>
          {EVENT_KEYS.map((key) => (
            <SettingsRow key={key} label={t(`notifications.events.${key}`)}>
              <SettingsToggle
                checked={notificationPreferences.events[key]}
                onChange={(value) => setEvent(key, value)}
                ariaLabel={t(`notifications.events.${key}`)}
              />
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsSection>

      <NotificationWebhookCard />
    </div>
  );
}
