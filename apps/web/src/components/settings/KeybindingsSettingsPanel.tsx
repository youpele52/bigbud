import { SettingsPageContainer } from "./settingsLayout";
import { KeybindingsSettingsSection } from "./KeybindingsSettingsSection";
import { VoiceSettingsShortcutLink } from "./VoiceSettingsShortcutLink";

export function KeybindingsSettingsPanel() {
  return (
    <SettingsPageContainer>
      <KeybindingsSettingsSection />
      <VoiceSettingsShortcutLink />
    </SettingsPageContainer>
  );
}
