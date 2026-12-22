import type {
  MaintenanceIncident,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useMaintenanceIncidentActions } from "./useMaintenanceIncidentActions";

const STATE_LABELS: Record<MaintenanceIncident["state"], string> = {
  new: "Needs attention",
  presented: "Needs attention",
  repairing: "Being fixed in a thread",
  waiting: "Waiting for a safe next step",
  blocked: "Needs attention",
  resolved: "Fixed and checked",
  cancelled: "Cancelled",
  dismissed: "Dismissed",
};

const NEEDS_ATTENTION: ReadonlySet<MaintenanceIncident["state"]> = new Set([
  "new",
  "presented",
  "blocked",
]);

function IncidentRow({ incident }: { incident: MaintenanceIncident }) {
  const { busy, dismiss, openRepairThread, reviewAndSend } =
    useMaintenanceIncidentActions(incident);
  const needsAttention = NEEDS_ATTENTION.has(incident.state);
  const canReview = needsAttention && incident.draft !== null && incident.childId === null;

  return (
    <SettingsRow
      embedded
      title={incident.title}
      description={STATE_LABELS[incident.state]}
      status={
        <span className="space-y-1 text-xs">
          <span className="block">{incident.detail ?? incident.suggestion}</span>
          {canReview && incident.draft?.modelNote ? (
            <span className="block">{incident.draft.modelNote}</span>
          ) : null}
        </span>
      }
      control={
        <div className="flex flex-wrap justify-end gap-2">
          {needsAttention ? (
            <Button
              size="xs"
              variant="outline"
              aria-label={`Dismiss ${incident.title}`}
              disabled={busy}
              onClick={() => void dismiss()}
            >
              Dismiss
            </Button>
          ) : null}
          {canReview ? (
            <Button
              size="xs"
              aria-label={`Review and send a fix for ${incident.title}`}
              disabled={busy}
              onClick={() => void reviewAndSend()}
            >
              Review and send
            </Button>
          ) : null}
          {incident.childId ? (
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Open thread for ${incident.title}`}
              onClick={openRepairThread}
            >
              Open thread
            </Button>
          ) : null}
        </div>
      }
      searchTerms={[incident.state, incident.suggestion]}
    />
  );
}

export function MaintenanceIncidentsSection({ snapshot }: { snapshot: MaintenanceSnapshot }) {
  return (
    <SettingsSection id="maintenance-repairs" title="Repairs">
      {snapshot.incidents.length === 0 ? (
        <p className="px-5 py-4 text-xs text-muted-foreground">No maintenance incidents.</p>
      ) : null}
      {snapshot.incidents.map((incident) => (
        <IncidentRow key={incident.id} incident={incident} />
      ))}
    </SettingsSection>
  );
}
