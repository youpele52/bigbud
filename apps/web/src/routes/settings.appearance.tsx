import { createFileRoute } from "@tanstack/react-router";

import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";
import { usePageTitle } from "../hooks/usePageTitle";

function SettingsAppearanceRouteView() {
  usePageTitle("Settings");

  return <AppearanceSettingsPanel />;
}

export const Route = createFileRoute("/settings/appearance")({
  component: SettingsAppearanceRouteView,
});
