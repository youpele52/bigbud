import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type {
  MaintenanceIncident,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { toastManager } from "../ui/toast.manager";
import { callMaintenance } from "./maintenance.client";

const STATE_LABELS: Record<MaintenanceIncident["state"], string> = {
  new: "Needs attention",
  presented: "Needs attention",
  repairing: "Repairing in the background",
  waiting: "Waiting for a safe next step",
  blocked: "Blocked",
  resolved: "Verified resolved",
  cancelled: "Cancelled",
  dismissed: "Dismissed",
};

function IncidentRow({
  incident,
  onSnapshot,
}: {
  incident: MaintenanceIncident;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
}) {
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const act = async (action: "present" | "resolve" | "dismiss" | "stop") => {
    if (busy) return;
    setBusy(true);
    try {
      if (action === "present") {
        const presented = await callMaintenance({
          action,
          incidentId: incident.id,
          threadId: null,
        });
        if (presented) onSnapshot(presented);
      } else {
        const next = await callMaintenance({ action, incidentId: incident.id });
        if (next) onSnapshot(next);
      }
    } catch {
      toastManager.add({
        type: "error",
        title: "Maintenance action could not be completed",
        description: "Check the incident status in Maintenance and try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  const canResolve = incident.state === "new" || incident.state === "presented";
  const runPresentedAction = async (action: "resolve" | "dismiss") => {
    if (incident.state === "new") await act("present");
    await act(action);
  };

  return (
    <SettingsRow
      embedded
      title={incident.title}
      description={STATE_LABELS[incident.state]}
      status={
        canResolve ? (
          <span className="space-y-1">
            <span className="block">{incident.suggestion}</span>
            <span className="block text-xs text-muted-foreground">
              Resolve now shares filtered diagnostics with your recent model and allows scoped
              repairs for this issue.
            </span>
          </span>
        ) : (
          (incident.detail ?? incident.suggestion)
        )
      }
      control={
        <div className="flex flex-wrap justify-end gap-2">
          {canResolve ? (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void runPresentedAction("dismiss")}
              >
                Never mind
              </Button>
              <Button size="xs" disabled={busy} onClick={() => void runPresentedAction("resolve")}>
                Resolve now
              </Button>
            </>
          ) : null}
          {incident.state === "repairing" ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => void act("stop")}>
              Stop repair
            </Button>
          ) : null}
          {incident.childId ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void navigate({ to: "/$threadId", params: { threadId: incident.childId! } })
              }
            >
              Open repair thread
            </Button>
          ) : null}
        </div>
      }
      searchTerms={[incident.state, incident.suggestion]}
    />
  );
}

export function MaintenanceIncidentsSection({
  snapshot,
  onSnapshot,
}: {
  snapshot: MaintenanceSnapshot;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
}) {
  return (
    <SettingsSection id="maintenance-repairs" title="Repairs">
      {snapshot.incidents.length === 0 ? (
        <p className="px-5 py-4 text-xs text-muted-foreground">No maintenance incidents.</p>
      ) : null}
      {snapshot.incidents.map((incident) => (
        <IncidentRow key={incident.id} incident={incident} onSnapshot={onSnapshot} />
      ))}
    </SettingsSection>
  );
}
