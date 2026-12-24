import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { MaintenanceIncident } from "@bigbud/contracts/server/maintenance.ts";

import { toastManager } from "../ui/toast.manager";
import { callMaintenance } from "./maintenance.client";
import { prepareRepairDraft } from "./maintenance.repairDraft";

/** The incident actions shared by the banner and the Repairs row. */
export function useMaintenanceIncidentActions(incident: MaintenanceIncident | null) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  const run = async (title: string, action: (incident: MaintenanceIncident) => Promise<void>) => {
    if (busy || !incident) return;
    setBusy(true);
    try {
      await action(incident);
    } catch {
      toastManager.add({
        type: "error",
        title,
        description: "Check the incident status in Maintenance and try again.",
      });
    } finally {
      setBusy(false);
    }
  };

  const openThread = (threadId: string) => navigate({ to: "/$threadId", params: { threadId } });

  return {
    busy,
    openRepairThread: () => {
      if (incident?.childId) void openThread(incident.childId);
    },
    reviewAndSend: () =>
      run("Could not open the repair thread", async ({ draft }) => {
        if (draft) await openThread(await prepareRepairDraft(draft));
      }),
    dismiss: () =>
      run("Could not dismiss this problem", async ({ id, state }) => {
        if (state === "new") {
          const next = await callMaintenance({
            action: "present",
            incidentId: id,
            threadId: null,
          });
          if (!next?.incidents.some((item) => item.id === id && item.state === "presented")) {
            throw new Error("Incident was not presented");
          }
        }
        if (!(await callMaintenance({ action: "dismiss", incidentId: id }))) {
          throw new Error("Maintenance is unavailable");
        }
      }),
  };
}
