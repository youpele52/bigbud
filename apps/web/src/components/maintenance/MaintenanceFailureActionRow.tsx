import { useRef, useState } from "react";
import type { MaintenancePolicy } from "@bigbud/contracts/server/maintenance.ts";

import { ConfirmationPanel } from "../common/ConfirmationPanel";
import { SettingsRow } from "../settings/settingsLayout";
import { AlertDialog, AlertDialogPopup } from "../ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

type FailureAction = MaintenancePolicy["failureAction"];

const LABELS: Record<FailureAction, string> = {
  draft: "Prepare a thread for me to send",
  auto: "Start fixing automatically",
};

const AUTO_DESCRIPTION =
  "bigbud sends the prompt with your last-used model. The agent can change software on this computer and uses your plan's allowance.";

const DESCRIPTIONS: Record<FailureAction, string> = {
  draft: "bigbud writes a prompt to fix the problem. Nothing is sent until you send it.",
  auto: AUTO_DESCRIPTION,
};

export function MaintenanceFailureActionRow({
  value,
  disabled,
  onChange,
}: {
  value: FailureAction;
  disabled: boolean;
  onChange: (value: FailureAction) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <SettingsRow
        title="When an update fails"
        description={DESCRIPTIONS[value]}
        searchTerms={Object.values(LABELS)}
        control={
          <Select
            value={value}
            disabled={disabled}
            onValueChange={(next) => {
              if (next === value) return;
              if (next === "auto") setConfirming(true);
              else if (next === "draft") onChange("draft");
            }}
          >
            <SelectTrigger
              ref={triggerRef}
              size="sm"
              variant="muted-outline"
              className="w-full sm:w-72"
              aria-label="When an update fails"
            >
              <SelectValue>
                {LABELS[value]}
                {value === "draft" ? " (default)" : ""}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">{LABELS.draft} (default)</SelectItem>
              <SelectItem value="auto">{LABELS.auto}</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup
          className="p-0"
          bottomStickOnMobile={false}
          initialFocus={cancelRef}
          finalFocus={triggerRef}
        >
          <ConfirmationPanel
            title="Start fixing failed updates automatically?"
            description={AUTO_DESCRIPTION}
            cancelLabel="Cancel"
            confirmLabel="Start automatically"
            cancelButtonRef={cancelRef}
            onCancel={() => setConfirming(false)}
            onConfirm={() => {
              setConfirming(false);
              onChange("auto");
            }}
          />
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
