import { useCallback, useEffect, useRef, useState } from "react";
import { WrenchIcon } from "lucide-react";
import { SettingsPageContainer, SettingsSection } from "../settings/settingsLayout";
import {
  callMaintenance,
  publishMaintenanceSnapshot,
  readMaintenanceBridge,
} from "./maintenance.client";
import { MaintenanceHistorySection } from "./MaintenanceHistorySection";
import { MaintenanceIncidentsSection } from "./MaintenanceIncidentsSection";
import { MaintenancePolicySection } from "./MaintenancePolicySection";
import { MaintenanceProgramsSection } from "./MaintenanceProgramsSection";
import { useMaintenanceSnapshot } from "./useMaintenanceSnapshot";
import { Button } from "../ui/button";

export function MaintenanceSettingsPanel() {
  const snapshot = useMaintenanceSnapshot();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const available = Boolean(readMaintenanceBridge());

  const refresh = useCallback(async () => {
    if (!available || busyRef.current) return;
    busyRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const next = await callMaintenance({ action: "snapshot" });
      if (next) publishMaintenanceSnapshot(next);
      else setError("Maintenance is not available in this window.");
    } catch {
      setError("Unable to load Maintenance status. Try again.");
    } finally {
      busyRef.current = false;
      setLoading(false);
    }
  }, [available]);

  useEffect(() => {
    if (!snapshot) void refresh();
  }, [refresh, snapshot]);

  return (
    <SettingsPageContainer>
      {!available ? (
        <SettingsSection title="Maintenance">
          <div className="space-y-2 px-5 py-4">
            <h3 className="flex items-center gap-2 text-sm font-medium">
              <WrenchIcon className="size-4" />
              Maintenance is not available here
            </h3>
            <p className="text-xs text-muted-foreground">
              Maintenance controls are available only in the main bigbud desktop window.
            </p>
          </div>
        </SettingsSection>
      ) : null}
      {available && !snapshot ? (
        <SettingsSection title="Maintenance">
          <div className="space-y-3 px-5 py-4">
            <p className="text-sm text-muted-foreground" role="status">
              {loading
                ? "Loading maintenance status…"
                : (error ?? "Maintenance status has not loaded.")}
            </p>
            <Button size="xs" variant="outline" disabled={loading} onClick={() => void refresh()}>
              Refresh
            </Button>
          </div>
        </SettingsSection>
      ) : null}
      {snapshot ? (
        <>
          {snapshot.warning ? (
            <p
              className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-xs text-warning-foreground"
              role="status"
            >
              {snapshot.warning}
            </p>
          ) : null}
          <MaintenancePolicySection snapshot={snapshot} onSnapshot={publishMaintenanceSnapshot} />
          <MaintenanceProgramsSection snapshot={snapshot} onSnapshot={publishMaintenanceSnapshot} />
          <MaintenanceIncidentsSection
            snapshot={snapshot}
            onSnapshot={publishMaintenanceSnapshot}
          />
          <MaintenanceHistorySection snapshot={snapshot} />
        </>
      ) : null}
    </SettingsPageContainer>
  );
}
