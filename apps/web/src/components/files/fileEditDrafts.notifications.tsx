import { Link } from "@tanstack/react-router";

import { SETTINGS_ANCHORS } from "../settings/settingsAnchor.ids";
import { toastManager } from "../ui/toast.manager";

export function notifyDirectSshSaveRefused(): void {
  toastManager.add({
    type: "warning",
    title: "Your changes couldn't be saved",
    description: (
      <>
        Your draft is retained. Copy your edits, then reconnect to this workspace using the bigbud
        remote agent.{" "}
        <Link
          to="/settings/remote"
          hash={SETTINGS_ANCHORS.remoteAgents}
          className="text-foreground underline underline-offset-2 hover:text-primary"
        >
          Open Remote settings
        </Link>
      </>
    ),
  });
}
