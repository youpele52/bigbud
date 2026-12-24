import { Mic2Icon } from "lucide-react";
import { useVoiceStore } from "../../stores/voice/voice.store";
import { VoiceShortcutControl } from "../voice/VoiceShortcutControl";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { KeybindingsSettingsSection } from "./KeybindingsSettingsSection";
import { VoiceSettingsShortcutLink } from "./VoiceSettingsShortcutLink";

export function KeybindingsSettingsPanel() {
  const voiceAvailable = useVoiceStore((store) => store.available);
  const voiceState = useVoiceStore((store) => store.state);

  return (
    <SettingsPageContainer>
      <KeybindingsSettingsSection />
      {voiceAvailable ? (
        <SettingsSection title="bigbud voice shortcut" icon={<Mic2Icon className="size-3" />}>
          {voiceState ? (
            <SettingsRow
              title="Device shortcut and activation"
              description="This device-only shortcut is independent of your application keybindings. Recording or testing it never starts the microphone."
            >
              <VoiceShortcutControl state={voiceState} />
            </SettingsRow>
          ) : (
            <SettingsRow description="Loading device-local voice settings…" />
          )}
        </SettingsSection>
      ) : null}
      <VoiceSettingsShortcutLink />
    </SettingsPageContainer>
  );
}
