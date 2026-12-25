import { SettingsPageContainer } from "./settingsLayout";
import { AiSettingsSection } from "./AiSettingsSection";
import { ComputerUseAccessSettingsSection } from "./ComputerUseAccessSettingsSection";
import { AgentAccessSettingsSection } from "./AgentAccessSettingsSection";
import { FileAccessSettingsSection } from "./FileAccessSettingsSection";
import { FloatingAssistantSettingsSection } from "./FloatingAssistantSettingsSection";
import { DelegatedThreadsSettingsSection } from "./DelegatedThreadsSettingsSection";
import { MacPermissionsSettingsSection } from "./MacPermissionsSettingsSection";

export function AiSettingsPanel() {
  return (
    <SettingsPageContainer>
      <AiSettingsSection />
      <FloatingAssistantSettingsSection />
      <ComputerUseAccessSettingsSection />
      <AgentAccessSettingsSection />
      <FileAccessSettingsSection />
      <MacPermissionsSettingsSection />
      <DelegatedThreadsSettingsSection />
    </SettingsPageContainer>
  );
}
