import { createFileRoute, redirect } from "@tanstack/react-router";

import { canOpenVoiceSettings } from "../components/voice/voiceAvailability";
import { VoiceSettingsPanel } from "../components/settings/VoiceSettingsPanel";
import { usePageTitle } from "../hooks/usePageTitle";

function SettingsVoiceRouteView() {
  usePageTitle("Settings");
  return <VoiceSettingsPanel />;
}

export const Route = createFileRoute("/settings/voice")({
  beforeLoad: () => {
    if (!canOpenVoiceSettings()) throw redirect({ to: "/settings/general" });
  },
  component: SettingsVoiceRouteView,
});
