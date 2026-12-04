import { RemoteAgentManagementSection } from "./RemoteAgentManagementSection";
import { SettingsPageContainer } from "./settingsLayout";
import { MobileRemoteControlSettingsSection } from "./MobileRemoteControlSettingsSection";
import { PeerPairingSettingsSection } from "./PeerPairingSettingsSection";
import { RemoteBackendSettingsSection } from "./RemoteBackendSettingsSection";
import { RemoteTerminalHooksSection } from "./RemoteTerminalHooksSection";

export function RemoteSettingsPanel() {
  return (
    <SettingsPageContainer>
      <MobileRemoteControlSettingsSection />
      <RemoteAgentManagementSection />
      <RemoteTerminalHooksSection />
      <RemoteBackendSettingsSection />
      <PeerPairingSettingsSection />
    </SettingsPageContainer>
  );
}
