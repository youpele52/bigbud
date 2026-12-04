import { ChevronRightIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import type {
  RemoteWorkspaceDraft,
  UpdateRemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";
import { RemoteWorkspaceAuthenticationFields } from "./SidebarRemoteWorkspaceDialog.authentication";
import type {
  BigbudRuntimeLocation,
  RemoteWorkspaceBigbudRuntime,
} from "./SidebarRemoteWorkspaceDialog.bigbudRuntime";
import type { RemoteWorkspaceFieldErrors } from "./SidebarRemoteWorkspaceDialog.options";
import { RemoteWorkspaceRuntimeFields } from "./SidebarRemoteWorkspaceDialog.runtime";
import { SidebarRemoteWorkspaceSshConfigConnectionFields } from "./SidebarRemoteWorkspaceDialog.sshConfigFields";
import {
  remoteWorkspaceAdvancedForcedOpen,
  remoteWorkspaceAdvancedInitiallyOpen,
  type SshConfigInheritedValues,
} from "./SidebarRemoteWorkspaceDialog.sshConfigInherited";

export const REMOTE_WORKSPACE_ADVANCED_LABEL = "Advanced";

function AdvancedGroup(props: { readonly title: string; readonly children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h3
        id={headingId}
        className="border-border/70 border-b pb-1 font-medium text-muted-foreground text-xs"
      >
        {props.title}
      </h3>
      {props.children}
    </section>
  );
}

/**
 * The dialog's one collapsible Advanced section. SSH-config mode groups the config overrides
 * (Connection, Authentication) before Where it runs; manual mode keeps those fields inline, so only
 * Where it runs appears here. Opens on its own when an edited workspace uses non-default values and
 * stays open while config overrides are set. Remount per dialog opening to re-evaluate that.
 */
export function RemoteWorkspaceAdvanced(props: {
  readonly draft: RemoteWorkspaceDraft;
  readonly fieldErrors: RemoteWorkspaceFieldErrors;
  readonly onFieldChange: UpdateRemoteWorkspaceDraft;
  readonly isEditing: boolean;
  readonly inherited: SshConfigInheritedValues;
  readonly location: BigbudRuntimeLocation;
  readonly onLocationChange: (location: BigbudRuntimeLocation) => void;
  readonly runtime: RemoteWorkspaceBigbudRuntime;
}) {
  const { draft, onFieldChange } = props;
  const isSshConfig = draft.connectionSource === "ssh-config";
  const [open, setOpen] = useState(() =>
    remoteWorkspaceAdvancedInitiallyOpen({ draft, isEditing: props.isEditing }),
  );
  const shown = open || remoteWorkspaceAdvancedForcedOpen(draft);
  return (
    <Collapsible open={shown} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground">
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 transition-transform", shown && "rotate-90")}
        />
        {REMOTE_WORKSPACE_ADVANCED_LABEL}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="space-y-5 pt-3">
          {isSshConfig ? (
            <>
              <AdvancedGroup title="Connection">
                <p className="text-muted-foreground text-xs leading-4">
                  Values from your SSH config are shown for this host. Change one to override it;
                  unchanged values keep following the config.
                </p>
                <SidebarRemoteWorkspaceSshConfigConnectionFields
                  draft={draft}
                  fieldErrors={props.fieldErrors}
                  inherited={props.inherited}
                  onFieldChange={onFieldChange}
                />
              </AdvancedGroup>
              <AdvancedGroup title="Authentication">
                <RemoteWorkspaceAuthenticationFields
                  draft={draft}
                  onFieldChange={onFieldChange}
                  identityFiles={props.inherited.identityFiles}
                  showHeading={false}
                />
              </AdvancedGroup>
            </>
          ) : null}
          <AdvancedGroup title="Where it runs">
            <RemoteWorkspaceRuntimeFields
              draft={draft}
              onFieldChange={onFieldChange}
              isEditing={props.isEditing}
              location={props.location}
              onLocationChange={props.onLocationChange}
              runtime={props.runtime}
            />
          </AdvancedGroup>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
