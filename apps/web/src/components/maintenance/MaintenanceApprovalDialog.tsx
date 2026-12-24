import { useRef, type RefObject } from "react";
import type { MaintenanceOperation } from "@bigbud/contracts/server/maintenance.operation.ts";
import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";

import { ConfirmationPanel } from "../common/ConfirmationPanel";
import { AlertDialog, AlertDialogPopup } from "../ui/alert-dialog";
import { describePackageChange, joinNames } from "./maintenance.operation.logic";
import { MaintenanceCompatibilityNote } from "./MaintenanceCompatibilityNote";

function ApprovalDetails({
  program,
  operation,
}: {
  program: MaintenanceProgram;
  operation: MaintenanceOperation;
}) {
  const requested = operation.changes.find((change) => change.kind === "requested");
  const others = operation.changes.filter((change) => change !== requested);
  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground">
        {requested
          ? describePackageChange(requested)
          : program.installed
            ? `${program.installed} to ${operation.version}`
            : operation.version}
      </p>
      <MaintenanceCompatibilityNote program={program} />
      {program.ownCommand ? (
        <p>
          Runs your command:{" "}
          <code className="font-mono break-all">{program.ownCommand.command}</code>
        </p>
      ) : others.length > 0 ? (
        <div>
          <p className="font-medium text-foreground">Other packages that will change</p>
          <ul aria-label="Other packages that will change" className="list-disc pl-5">
            {others.map((change) => (
              <li key={`${change.kind}:${change.name}`} className="break-words">
                {change.name}: {describePackageChange(change)}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p>No other packages will change.</p>
      )}
      {operation.services.length > 0 ? (
        <p>
          Restarts {joinNames(operation.services)} after the update.
          {operation.servicesShared ? " Other apps using it will be interrupted briefly." : ""}
        </p>
      ) : null}
      <p>
        {operation.keepsOldCopy
          ? `bigbud keeps the current version for up to 30 days in case it is needed for a repair.${
              program.installer.startsWith("Homebrew")
                ? " It never puts that copy back into Homebrew by itself."
                : ""
            }`
          : "The current version is not kept, so bigbud can't restore it if the update fails."}
      </p>
      {operation.idleUnconfirmed ? (
        <p>
          bigbud can’t confirm that {program.name} is idle. Close it everywhere before you continue;
          the update won’t wait for it.
        </p>
      ) : null}
      {operation.waitingFor.length > 0 ? (
        <div>
          <p className="font-medium text-foreground">The update will wait for</p>
          <ul aria-label="The update will wait for" className="list-disc pl-5">
            {operation.waitingFor.map((name) => (
              <li key={name} className="break-words">
                {name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function MaintenanceApprovalDialog({
  program,
  operation,
  open,
  busy,
  returnFocusRef,
  onClose,
  onApprove,
  onCancel,
}: {
  program: MaintenanceProgram;
  operation: MaintenanceOperation;
  open: boolean;
  busy: boolean;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  /** Closing without deciding leaves the update ready to review. */
  onClose: () => void;
  onApprove: (digest: string) => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { digest } = operation;
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <AlertDialogPopup
        className="p-0"
        bottomStickOnMobile={false}
        initialFocus={cancelRef}
        finalFocus={returnFocusRef}
      >
        <ConfirmationPanel
          title={`Update ${program.name}?`}
          description={null}
          descriptionSlot={<ApprovalDetails program={program} operation={operation} />}
          cancelLabel="Cancel"
          confirmLabel="Update"
          busy={busy}
          confirmDisabled={digest === null}
          cancelButtonRef={cancelRef}
          onCancel={onCancel}
          onConfirm={() => digest !== null && onApprove(digest)}
        />
      </AlertDialogPopup>
    </AlertDialog>
  );
}
