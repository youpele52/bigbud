import { useState } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";

export const REMOTE_BACKEND_INSTALL_HELPER =
  "Installs bigbud in ~/.bigbud/backend on this Linux host and starts it. This can take a few minutes.";

/** The explicit boot-startup choice (D8) that belongs to Install; off unless the user ticks it. */
export function RemoteBackendBootChoice(props: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "flex items-center gap-2 text-xs text-foreground",
        props.disabled && "cursor-not-allowed opacity-64",
      )}
    >
      <Checkbox
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={(checked) => props.onCheckedChange(checked === true)}
      />
      Start when the server boots
    </label>
  );
}

/** Install button plus the boot-startup choice, stacked, for the remote workspace dialog. */
export function RemoteBackendInstallAction(props: {
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly showHelper: boolean;
  readonly label?: string;
  readonly onInstall: (enableBoot: boolean) => void;
}) {
  const [enableBoot, setEnableBoot] = useState(false);
  return (
    <div className="space-y-2">
      <RemoteBackendBootChoice
        checked={enableBoot}
        disabled={props.disabled}
        onCheckedChange={setEnableBoot}
      />
      <div className="space-y-1">
        <Button
          variant="outline"
          disabled={props.disabled}
          onClick={() => props.onInstall(enableBoot)}
        >
          {props.busy ? "Installing…" : (props.label ?? "Install")}
        </Button>
        {props.showHelper ? (
          <p className="text-xs text-muted-foreground">{REMOTE_BACKEND_INSTALL_HELPER}</p>
        ) : null}
      </div>
    </div>
  );
}
