import { Link } from "@tanstack/react-router";

import { canOpenVoiceSettings } from "../voice/voiceAvailability";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function VoiceSettingsShortcutLink() {
  if (!canOpenVoiceSettings()) return null;

  return (
    <SettingsSection title="Voice">
      <SettingsRow
        title="Local dictation"
        description="Manage speech models, microphone access, the shortcut, and preview behavior in one place."
        control={
          <Link to="/settings/voice">
            <Button size="sm" variant="outline">
              Open Voice settings
            </Button>
          </Link>
        }
      />
    </SettingsSection>
  );
}
