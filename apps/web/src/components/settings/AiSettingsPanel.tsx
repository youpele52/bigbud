import { SettingsPageContainer } from "./settingsLayout";
import { AiSettingsSection } from "./AiSettingsSection";
import { ComputerUseAccessSettingsSection } from "./ComputerUseAccessSettingsSection";
import { FileAccessSettingsSection } from "./FileAccessSettingsSection";
import { SearchSettingsSection } from "./SearchSettingsSection";
import { FloatingAssistantSettingsSection } from "./FloatingAssistantSettingsSection";
import { DelegatedThreadsSettingsSection } from "./DelegatedThreadsSettingsSection";
import { VoiceSettingsShortcutLink } from "./VoiceSettingsShortcutLink";

export function AiSettingsPanel() {
  return (
    <SettingsPageContainer>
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
