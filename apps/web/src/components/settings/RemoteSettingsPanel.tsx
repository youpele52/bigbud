import { RemoteAgentManagementSection } from "./RemoteAgentManagementSection";
import { SettingsPageContainer } from "./settingsLayout";
import { MobileRemoteControlSettingsSection } from "./MobileRemoteControlSettingsSection";
import { PeerPairingSettingsSection } from "./PeerPairingSettingsSection";
import { RemoteBackendSettingsSection } from "./RemoteBackendSettingsSection";

export function RemoteSettingsPanel() {
  return (
    <SettingsPageContainer>
      <MobileRemoteControlSettingsSection />
      <RemoteAgentManagementSection />
      <RemoteBackendSettingsSection />
      <PeerPairingSettingsSection />
    </SettingsPageContainer>
  );
}
