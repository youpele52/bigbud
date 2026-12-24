import { SettingsPageContainer } from "./settingsLayout";
import { AiSettingsSection } from "./AiSettingsSection";
import { ComputerUseAccessSettingsSection } from "./ComputerUseAccessSettingsSection";
import { AgentAccessSettingsSection } from "./AgentAccessSettingsSection";
import { FileAccessSettingsSection } from "./FileAccessSettingsSection";
import { SearchSettingsSection } from "./SearchSettingsSection";
import { FloatingAssistantSettingsSection } from "./FloatingAssistantSettingsSection";
import { DelegatedThreadsSettingsSection } from "./DelegatedThreadsSettingsSection";
import { VoiceSettingsShortcutLink } from "./VoiceSettingsShortcutLink";

export function AiSettingsPanel() {
  return (
    <SettingsPageContainer>
      <AgentAccessSettingsSection />
      <FileAccessSettingsSection />
      <SearchSettingsSection />
      <FloatingAssistantSettingsSection />
      <ComputerUseAccessSettingsSection />
      <DelegatedThreadsSettingsSection />
      <AiSettingsSection />
      <VoiceSettingsShortcutLink />
    </SettingsPageContainer>
  );
}
