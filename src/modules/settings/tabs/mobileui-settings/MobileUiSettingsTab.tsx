// [local] Settings > MobileUI: the settings this edition adds that have no home in the original
// tabs. The look (skin, its options, the agent reply bubble) stays under Appearance and the
// server's own controls under Server; this tab holds behaviour switches and server switches.
import type { useServerControl } from '@/modules/settings/hooks/useServerControl';
import { useServerSettings } from '@/modules/settings/hooks/useServerSettings';
import AboutEditionSection from '@/modules/settings/tabs/mobileui-settings/AboutEditionSection';
import AgentsSection from '@/modules/settings/tabs/mobileui-settings/AgentsSection';
import ConversationSection from '@/modules/settings/tabs/mobileui-settings/ConversationSection';
import FilesSection from '@/modules/settings/tabs/mobileui-settings/FilesSection';
import PhoneSection from '@/modules/settings/tabs/mobileui-settings/PhoneSection';
import { ExtraReadRootsRow, FileTreeMaxEntriesRow } from '@/modules/settings/tabs/mobileui-settings/ServerSwitches';

type MobileUiSettingsTabProps = {
  /** Settings' own server control: the switches' "Restart now" uses it for a script-managed server. */
  serverControl: ReturnType<typeof useServerControl>;
};

export default function MobileUiSettingsTab({ serverControl }: MobileUiSettingsTabProps) {
  // Server switches; absent on the hosted build and on servers without the endpoint.
  const serverSettings = useServerSettings();
  const switchContext = { settings: serverSettings, serverControl };

  return (
    <div className="min-w-0 space-y-8" data-testid="mobileui-settings">
      <ConversationSection />
      <PhoneSection />
      <FilesSection
        serverSwitches={serverSettings.overview && (
          <>
            <FileTreeMaxEntriesRow context={switchContext} />
            <ExtraReadRootsRow context={switchContext} />
          </>
        )}
      />
      <AgentsSection context={switchContext} />
      <AboutEditionSection />
    </div>
  );
}
