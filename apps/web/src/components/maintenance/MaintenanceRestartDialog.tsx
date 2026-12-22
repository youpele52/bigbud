import { useEffect, useRef, useState } from "react";
import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";

import { ConfirmationPanel } from "../common/ConfirmationPanel";
import { AlertDialog, AlertDialogPopup } from "../ui/alert-dialog";
import { useRestartApplication } from "./useRestartApplication";

/** Offered once per operation in this window session; the row keeps its own restart button. */
const offeredRestarts = new Set<string>();

const restartKey = (program: MaintenanceProgram) =>
  `${program.id}:${program.operation?.id ?? program.installed ?? ""}`;

export function MaintenanceRestartDialog({
  programs,
}: {
  programs: readonly MaintenanceProgram[];
}) {
  const [offered, setOffered] = useState<string | null>(null);
  const { restart, restarting } = useRestartApplication();
  const laterRef = useRef<HTMLButtonElement>(null);
  const waiting = programs.filter((program) => program.needsAppRestart);
  const program = waiting.find((candidate) => restartKey(candidate) === offered);
  const next = program
    ? undefined
    : waiting.map(restartKey).find((key) => !offeredRestarts.has(key));

  useEffect(() => {
    if (next === undefined) return;
    offeredRestarts.add(next);
    setOffered(next);
  }, [next]);

  if (!program) return null;
  const later = () => {
    if (!restarting) setOffered(null);
  };
  return (
    <AlertDialog open onOpenChange={(open) => !open && later()}>
      <AlertDialogPopup className="p-0" bottomStickOnMobile={false} initialFocus={laterRef}>
        <ConfirmationPanel
          title={`${program.name} was updated, but bigbud couldn't reconnect. Restart bigbud?`}
          description="Messages waiting for this tool stay queued and send after bigbud reconnects."
          cancelLabel="Later"
          confirmLabel="Restart bigbud"
          busy={restarting}
          cancelButtonRef={laterRef}
          onCancel={later}
          onConfirm={restart}
        />
      </AlertDialogPopup>
    </AlertDialog>
  );
}
