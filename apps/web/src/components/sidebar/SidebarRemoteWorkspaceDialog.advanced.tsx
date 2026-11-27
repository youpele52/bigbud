import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { REMOTE_BACKEND_UNAVAILABLE_MESSAGE } from "../remote-backend/RemoteBackendInstall.logic";
import { RemoteBackendInstallAction } from "../remote-backend/RemoteBackendInstallAction";
import { RemoteAgentNotice } from "../settings/RemoteAgentManagementSection.host";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import type {
  RemoteWorkspaceDraft,
  UpdateRemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";
import {
  hasNonDefaultRuntimeOptions,
  type BigbudRuntimeLocation,
  type RemoteWorkspaceBigbudRuntime,
} from "./SidebarRemoteWorkspaceDialog.bigbudRuntime";
import { RemoteWorkspaceOptionButton } from "./SidebarRemoteWorkspaceDialog.options";
import { RemoteHostProviderAvailabilityCheck } from "./SidebarRemoteWorkspaceDialog.remoteProviders";

export const PROVIDER_RUNS_WITH_BIGBUD_NOTE = "The AI provider runs on the server with bigbud.";
/** Matches conversion: no history moves, and this computer's chats for the folder can no longer
 * start turns there once the server owns it (workspaceMode.conversion). */
export const EXISTING_CHATS_NOTE =
  "Existing chats stay on this computer but can no longer run in this folder; new chats run on the server.";
export const NEW_WORKSPACE_ON_SERVER_NOTE =
  "You add this folder in the remote backend window, where bigbud runs on the server.";

const noteClassName = "text-muted-foreground text-xs leading-4";

function ProviderRuntimeChoice(props: {
  readonly draft: RemoteWorkspaceDraft;
  readonly onFieldChange: UpdateRemoteWorkspaceDraft;
}) {
  const { draft, onFieldChange } = props;
  return (
    <div aria-label="Where the AI provider runs" className="grid gap-2 sm:grid-cols-2" role="group">
      <RemoteWorkspaceOptionButton
        active={draft.providerRuntimeLocation === "local"}
        description="Run the provider on this computer while working in the remote folder."
        label="On this computer"
        onClick={() => onFieldChange("providerRuntimeLocation", "local")}
      />
      <RemoteWorkspaceOptionButton
        active={draft.providerRuntimeLocation === "remote"}
        description="Run the provider CLI on the remote host. Needs the CLI and its sign-in there."
        label="On the remote host"
        onClick={() => onFieldChange("providerRuntimeLocation", "remote")}
      />
    </div>
  );
}

function ProviderRuntimeSection(props: {
  readonly draft: RemoteWorkspaceDraft;
  readonly onFieldChange: UpdateRemoteWorkspaceDraft;
}) {
  return (
    <>
      <ProviderRuntimeChoice draft={props.draft} onFieldChange={props.onFieldChange} />
      {props.draft.providerRuntimeLocation === "remote" ? (
        <RemoteHostProviderAvailabilityCheck draft={props.draft} />
      ) : null}
    </>
  );
}

/** "On the server": whether the chosen host has a backend, with the shared Install action. */
function ServerBackendStatus(props: {
  readonly runtime: RemoteWorkspaceBigbudRuntime;
  readonly isEditing: boolean;
}) {
  const { runtime } = props;
  const { profiles } = runtime.backend;
  const status = !runtime.target ? (
    <p className={noteClassName}>Choose a host first.</p>
  ) : profiles.status === "loading" ? (
    <p className={noteClassName}>Checking {runtime.hostLabel}…</p>
  ) : profiles.status === "failed" ? (
    <p role="status" className="text-warning-foreground text-xs leading-4">
      {profiles.message}
    </p>
  ) : runtime.profile ? (
    <p className={noteClassName}>
      Installed on {runtime.hostLabel}. Open remote backend to work there.
    </p>
  ) : (
    <div className="space-y-2" data-testid="remote-backend-not-installed">
      <p className="text-xs font-medium text-foreground">Not installed on {runtime.hostLabel}</p>
      <RemoteBackendInstallAction
        busy={runtime.busy}
        disabled={runtime.busy}
        showHelper
        onInstall={runtime.install}
      />
    </div>
  );
  return (
    <div className="space-y-2">
      <p className={noteClassName}>
        {props.isEditing ? EXISTING_CHATS_NOTE : NEW_WORKSPACE_ON_SERVER_NOTE}
      </p>
      {status}
      {runtime.notice ? <RemoteAgentNotice notice={runtime.notice} /> : null}
    </div>
  );
}

/** Collapsed by default: where bigbud runs and where the AI provider runs. Opens on its own when an
 * edited workspace uses non-default values. Remount per dialog opening to re-evaluate that. */
export function RemoteWorkspaceRuntimeAdvanced(props: {
  readonly draft: RemoteWorkspaceDraft;
  readonly onFieldChange: UpdateRemoteWorkspaceDraft;
  readonly isEditing: boolean;
  readonly location: BigbudRuntimeLocation;
  readonly onLocationChange: (location: BigbudRuntimeLocation) => void;
  readonly runtime: RemoteWorkspaceBigbudRuntime;
}) {
  const { draft, location, runtime } = props;
  const [open, setOpen] = useState(() => props.isEditing && hasNonDefaultRuntimeOptions(draft));
  const serverUnavailable =
    runtime.availability === "available"
      ? null
      : REMOTE_BACKEND_UNAVAILABLE_MESSAGE[runtime.availability];
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground">
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
        />
        Advanced: where bigbud and the AI provider run
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="space-y-4 pt-3">
          <div className="space-y-2">
            <div className="text-xs font-medium text-foreground">Where bigbud runs</div>
            <div aria-label="Where bigbud runs" className="grid gap-2 sm:grid-cols-2" role="group">
              <RemoteWorkspaceOptionButton
                active={location === "local"}
                description="bigbud runs here and stops when your computer is off."
                label="On this computer"
                onClick={() => props.onLocationChange("local")}
              />
              <RemoteWorkspaceOptionButton
                active={location === "server"}
                disabled={serverUnavailable !== null}
                description={
                  serverUnavailable ??
                  "bigbud keeps working on the server when your computer is off."
                }
                label="On the server"
                onClick={() => props.onLocationChange("server")}
              />
            </div>
            {location === "server" ? (
              <ServerBackendStatus runtime={runtime} isEditing={props.isEditing} />
            ) : null}
          </div>
          <div className="space-y-2">
            <div className="text-xs font-medium text-foreground">Where the AI provider runs</div>
            {location === "server" ? (
              <p className={noteClassName}>{PROVIDER_RUNS_WITH_BIGBUD_NOTE}</p>
            ) : (
              <ProviderRuntimeSection draft={draft} onFieldChange={props.onFieldChange} />
            )}
          </div>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
