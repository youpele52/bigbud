import { createFileRoute } from "@tanstack/react-router";

import { MaintenanceSettingsPanel } from "../components/maintenance/MaintenanceSettingsPanel";
import { usePageTitle } from "../hooks/usePageTitle";
import { useSettingsAnchorTarget } from "../components/settings/settingsAnchor";
import { SETTINGS_ANCHORS } from "../components/settings/settingsAnchor.ids";

function SettingsMaintenanceRouteView() {
  usePageTitle("Maintenance");
  useSettingsAnchorTarget(SETTINGS_ANCHORS.maintenanceSchedule);
  useSettingsAnchorTarget(SETTINGS_ANCHORS.maintenancePrograms);
  useSettingsAnchorTarget(SETTINGS_ANCHORS.maintenanceManaged);
  useSettingsAnchorTarget(SETTINGS_ANCHORS.maintenanceMissing);
  useSettingsAnchorTarget(SETTINGS_ANCHORS.maintenanceRepairs);
  useSettingsAnchorTarget(SETTINGS_ANCHORS.maintenanceHistory);
  return <MaintenanceSettingsPanel />;
}

export const Route = createFileRoute("/settings/maintenance")({
  component: SettingsMaintenanceRouteView,
});
