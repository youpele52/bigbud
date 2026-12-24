import type { MaintenanceIncident } from "@bigbud/contracts/server/maintenance.ts";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { useMaintenanceIncidentActions } from "./useMaintenanceIncidentActions";

export function MaintenanceIncidentBanner({ incident }: { incident: MaintenanceIncident }) {
  const { busy, dismiss, openRepairThread, reviewAndSend } =
    useMaintenanceIncidentActions(incident);
  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-40 mx-auto max-w-2xl sm:inset-x-6 sm:top-3 sm:bottom-auto">
      <Alert
        role="alert"
        variant="error"
        className="pointer-events-auto bg-card shadow-lg"
        aria-live="assertive"
      >
        <AlertTitle>{incident.title}</AlertTitle>
        <AlertDescription>
          <span>{incident.suggestion}</span>
          {incident.draft?.modelNote ? <span>{incident.draft.modelNote}</span> : null}
        </AlertDescription>
        <AlertAction className="col-span-full col-start-1! row-auto! row-span-1! mt-2 flex-wrap">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void dismiss()}>
            Dismiss
          </Button>
          {incident.childId ? (
            <Button size="xs" onClick={openRepairThread}>
              Open thread
            </Button>
          ) : incident.draft ? (
            <Button size="xs" disabled={busy} onClick={() => void reviewAndSend()}>
              Review and send
            </Button>
          ) : null}
        </AlertAction>
      </Alert>
    </div>
  );
}
