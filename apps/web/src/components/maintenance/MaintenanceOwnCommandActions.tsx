import { useRef, useState } from "react";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { ConfirmationPanel } from "../common/ConfirmationPanel";
import { AlertDialog, AlertDialogPopup } from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { MaintenanceOwnCommandDialog } from "./MaintenanceOwnCommandDialog";

/** The user's own update command in a row's details, with the ways to change it. */
export function MaintenanceOwnCommandActions({
  program,
  snapshot,
  disabled,
  onSnapshot,
  onRemove,
}: {
  program: MaintenanceProgram;
  snapshot: MaintenanceSnapshot;
  disabled: boolean;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
  onRemove: () => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { ownCommand, addedByUser } = program;
  if (!program.canSetCommand && !ownCommand) return null;
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      {ownCommand ? (
        <p>
          Update command: <code className="font-mono break-all">{ownCommand.command}</code>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {program.canSetCommand ? (
          <Button
            size="xs"
            variant="outline"
            aria-label={
              ownCommand ? `Edit ${program.name}` : `Use your own command for ${program.name}`
            }
            disabled={disabled}
            onClick={() => setEditing(true)}
          >
            {ownCommand ? "Edit" : "Use your own command"}
          </Button>
        ) : null}
        {ownCommand ? (
          <Button
            size="xs"
            variant="ghost"
            aria-label={`Remove ${addedByUser ? program.name : `the command for ${program.name}`}`}
            disabled={disabled}
            onClick={() => setRemoving(true)}
          >
            {addedByUser ? "Remove" : "Remove command"}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <MaintenanceOwnCommandDialog
          program={program}
          snapshot={snapshot}
          onSnapshot={onSnapshot}
          onClose={() => setEditing(false)}
        />
      ) : null}
      <AlertDialog
        open={removing}
        onOpenChange={(open) => !open && !disabled && setRemoving(false)}
      >
        <AlertDialogPopup className="p-0" bottomStickOnMobile={false} initialFocus={cancelRef}>
          <ConfirmationPanel
            title={
              addedByUser ? `Remove ${program.name}?` : `Remove the command for ${program.name}?`
            }
            description={
              addedByUser
                ? "bigbud stops updating it. The tool itself stays installed."
                : "bigbud goes back to the tool’s own installer. The tool stays as it is."
            }
            cancelLabel="Cancel"
            confirmLabel="Remove"
            confirmVariant="destructive"
            busy={disabled}
            cancelButtonRef={cancelRef}
            onCancel={() => setRemoving(false)}
            onConfirm={() => void onRemove().then((removed) => removed && setRemoving(false))}
          />
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
