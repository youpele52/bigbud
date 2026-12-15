import { RemoteAgentManagementSection } from "./RemoteAgentManagementSection";
import { SettingsPageContainer } from "./settingsLayout";
import { MobileRemoteControlSettingsSection } from "./MobileRemoteControlSettingsSection";
import { PeerPairingSettingsSection } from "./PeerPairingSettingsSection";
import { RemoteBackendSettingsSection } from "./RemoteBackendSettingsSection";
import { RemoteTerminalHooksSection } from "./RemoteTerminalHooksSection";
import { SettingsSection, SettingsRow } from "./settingsLayout";
import { SettingsMaintenanceLink } from "./SettingsMaintenanceLink";

export function RemoteSettingsPanel() {
  return (
    <SettingsPageContainer>
      <SettingsSection title="Maintenance">
        <SettingsRow
          title="Remote update status"
          description="Review maintenance policy and status for eligible remote installations."
          control={<SettingsMaintenanceLink label="Open Maintenance" />}
        />
      </SettingsSection>
      <MobileRemoteControlSettingsSection />
      <RemoteAgentManagementSection />
      <RemoteTerminalHooksSection />
      <RemoteBackendSettingsSection />
      <PeerPairingSettingsSection />
    </SettingsPageContainer>
  );
}
