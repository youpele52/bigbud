import { createFileRoute } from "@tanstack/react-router";

import { RemoteSettingsPanel } from "../components/settings/SettingsPanels";
import { useSettingsAnchorTarget } from "../components/settings/settingsAnchor";
import { SETTINGS_ANCHORS } from "../components/settings/settingsAnchor.ids";
import { usePageTitle } from "../hooks/usePageTitle";

function SettingsRemoteRouteView() {
  usePageTitle("Remote");
  useSettingsAnchorTarget(SETTINGS_ANCHORS.remoteAgents);

  return <RemoteSettingsPanel />;
}

export const Route = createFileRoute("/settings/remote")({
  component: SettingsRemoteRouteView,
});
