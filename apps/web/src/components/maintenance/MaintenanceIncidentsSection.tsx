import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { PROVIDER_KINDS } from "@bigbud/contracts/constants/provider.constant.ts";
import type {
  ModelSelection,
  ProviderKind,
} from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import { useServerProviders } from "~/rpc/serverState";
import { ProviderModelPicker } from "../chat/provider/ProviderModelPicker";
import type { ModelOption } from "../chat/provider/ProviderModelPicker.models";
import type {
  MaintenanceIncident,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { toastManager } from "../ui/toast.manager";
import { callMaintenance } from "./maintenance.client";
import {
  createMaintenanceRepairModelSelection,
  getMaintenanceRepairModelOptions,
  MAINTENANCE_REPAIR_PROVIDER,
} from "./maintenance.modelSelection";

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
  const [selectedModel, setSelectedModel] = useState<ModelSelection | null>(null);
  const navigate = useNavigate();
  const providers = useServerProviders();
  const repairModelOptions = getMaintenanceRepairModelOptions(providers);
  const modelOptionsByProvider = Object.fromEntries(
    PROVIDER_KINDS.map((provider) => [
      provider,
      provider === MAINTENANCE_REPAIR_PROVIDER ? repairModelOptions : [],
    ]),
  ) as Record<ProviderKind, ReadonlyArray<ModelOption>>;
  const selectedModelIsAvailable = selectedModel
    ? repairModelOptions.some((option) => option.slug === selectedModel.model)
    : false;
  const act = async (action: "present" | "resolve" | "resolveWithModel" | "dismiss" | "stop") => {
    if (busy) return null;
    setBusy(true);
    try {
      const next =
        action === "present"
          ? await callMaintenance({ action, incidentId: incident.id, threadId: null })
          : action === "resolveWithModel"
            ? selectedModel
              ? await callMaintenance({
                  action,
                  incidentId: incident.id,
                  modelSelection: selectedModel,
                })
              : null
            : await callMaintenance({ action, incidentId: incident.id });
      if (next) onSnapshot(next);
      return next;
    } catch {
      toastManager.add({
        type: "error",
        title: "Maintenance action could not be completed",
        description: "Check the incident status in Maintenance and try again.",
      });
      return null;
    } finally {
      setBusy(false);
    }
  };
  const canResolve = incident.state === "new" || incident.state === "presented";
  const canChooseModel =
    canResolve ||
    (incident.state === "blocked" &&
      incident.childId === null &&
      incident.detail ===
        "No eligible, locally available accepted human model is available for repair.");
  const runPresentedAction = async (action: "resolve" | "resolveWithModel" | "dismiss") => {
    if (action === "resolveWithModel" && !selectedModel) return;
    if (incident.state === "new") {
      const next = await act("present");
      if (!next?.incidents.some((item) => item.id === incident.id && item.state === "presented")) {
        return;
      }
    }
    const next = await act(action);
    if (
      action === "resolveWithModel" &&
      next?.incidents.some(
        (item) =>
          item.id === incident.id && (item.state === "presented" || item.state === "blocked"),
      )
    ) {
      toastManager.add({
        type: "warning",
        title: "Selected repair model was not accepted",
        description:
          "No repair was started. Maintenance must be updated before this choice can run.",
      });
    }
  };

  return (
    <SettingsRow
      embedded
      title={incident.title}
      description={STATE_LABELS[incident.state]}
      status={
        canChooseModel ? (
          <span className="space-y-1">
            <span className="block">{incident.suggestion}</span>
            <span className="block text-xs text-muted-foreground">
              Choosing a model does not start repair. Resolve now shares filtered diagnostics and
              authorizes a scoped background repair.
            </span>
          </span>
        ) : (
          (incident.detail ?? incident.suggestion)
        )
      }
      control={
        <div className="flex flex-wrap justify-end gap-2">
          {canChooseModel ? (
            <div className="flex min-w-56 flex-wrap items-center justify-end gap-2">
              <span className="text-xs text-muted-foreground">Optional isolated model</span>
              {repairModelOptions.length > 0 ? (
                <ProviderModelPicker
                  provider={MAINTENANCE_REPAIR_PROVIDER}
                  model={selectedModel?.model ?? ""}
                  lockedProvider={MAINTENANCE_REPAIR_PROVIDER}
                  allowedProviders={[MAINTENANCE_REPAIR_PROVIDER]}
                  providers={providers}
                  modelOptionsByProvider={modelOptionsByProvider}
                  enableRecentlyUsed={false}
                  triggerVariant="outline"
                  triggerLabel={selectedModel?.model ?? "Choose model"}
                  onProviderModelChange={(provider, model) => {
                    if (provider === MAINTENANCE_REPAIR_PROVIDER) {
                      setSelectedModel(createMaintenanceRepairModelSelection(model));
                    }
                  }}
                />
              ) : (
                <span className="text-xs text-muted-foreground">No enabled isolated model</span>
              )}
            </div>
          ) : null}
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
              <Button
                size="xs"
                disabled={busy || (selectedModel !== null && !selectedModelIsAvailable)}
                onClick={() =>
                  void runPresentedAction(selectedModel ? "resolveWithModel" : "resolve")
                }
              >
                {selectedModel ? "Resolve with selected model" : "Resolve now"}
              </Button>
            </>
          ) : null}
          {incident.state === "blocked" && canChooseModel && selectedModel ? (
            <Button
              size="xs"
              disabled={busy || !selectedModelIsAvailable}
              onClick={() => void runPresentedAction("resolveWithModel")}
            >
              Try selected model
            </Button>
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
