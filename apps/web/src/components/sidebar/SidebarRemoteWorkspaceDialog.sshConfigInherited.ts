import { useCallback, useEffect, useRef } from "react";

import type { ServerSshConfigHost } from "@bigbud/contracts/server/server.sshConfig";

import {
  hasRemoteWorkspaceConnectionOverrides,
  type RemoteWorkspaceDraft,
  type UpdateRemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";
import { hasNonDefaultRuntimeOptions } from "./SidebarRemoteWorkspaceDialog.bigbudRuntime";
import type { SshConfigHostsState } from "./SidebarRemoteWorkspaceDialog.sshConfigHosts";

/** What the SSH config sets for the chosen alias. Shown in the dialog, never saved as overrides. */
export interface SshConfigInheritedValues {
  readonly username?: string;
  readonly port?: string;
  readonly identityFiles: ReadonlyArray<string>;
}

export const NO_SSH_CONFIG_INHERITED_VALUES: SshConfigInheritedValues = { identityFiles: [] };

export function sshConfigInheritedValues(
  host: ServerSshConfigHost | undefined,
): SshConfigInheritedValues {
  if (!host) return NO_SSH_CONFIG_INHERITED_VALUES;
  return {
    ...(host.user ? { username: host.user } : {}),
    ...(host.port ? { port: host.port } : {}),
    identityFiles: host.identityFiles ?? [],
  };
}

/** The listed config host for the draft's alias, or undefined while loading or when unknown. */
export function findSelectedSshConfigHost(
  hosts: SshConfigHostsState,
  alias: string,
): ServerSshConfigHost | undefined {
  const selected = alias.trim();
  if (hosts.status !== "ready" || !selected) return undefined;
  return hosts.result.hosts.find((host) => host.alias === selected);
}

/** An input that matches the config value is not an override: saving it would pin the value and
 * stop later `~/.ssh/config` edits from applying. */
export function sshConfigOverrideValue(typed: string, inherited: string | undefined): string {
  return inherited !== undefined && typed.trim() === inherited ? "" : typed;
}

/**
 * The display name to prefill when an alias is chosen, or null to leave it. The name follows the
 * alias only while it is blank or still the last prefill, so a typed or saved name always sticks.
 */
export function prefilledSshConfigDisplayName(input: {
  readonly displayName: string;
  readonly lastPrefill: string | null;
  readonly alias: string;
}): string | null {
  const current = input.displayName.trim();
  if (current.length > 0 && current !== input.lastPrefill) return null;
  return current === input.alias ? null : input.alias;
}

/** Advanced opens on its own for an edited workspace with non-default values; config overrides
 * keep it open so they are never hidden. */
export function remoteWorkspaceAdvancedInitiallyOpen(input: {
  readonly draft: RemoteWorkspaceDraft;
  readonly isEditing: boolean;
}): boolean {
  return (
    input.isEditing &&
    (hasNonDefaultRuntimeOptions(input.draft) || remoteWorkspaceAdvancedForcedOpen(input.draft))
  );
}

export function remoteWorkspaceAdvancedForcedOpen(draft: RemoteWorkspaceDraft): boolean {
  return draft.connectionSource === "ssh-config" && hasRemoteWorkspaceConnectionOverrides(draft);
}

/** Picks an SSH config alias and prefills Display name with it until the user names it. */
export function useSshConfigHostSelection(input: {
  readonly open: boolean;
  readonly draft: RemoteWorkspaceDraft;
  readonly onFieldChange: UpdateRemoteWorkspaceDraft;
}) {
  const { open, draft, onFieldChange } = input;
  const lastPrefillRef = useRef<string | null>(null);
  useEffect(() => {
    if (open) lastPrefillRef.current = null;
  }, [open]);
  return useCallback(
    (alias: string) => {
      onFieldChange("host", alias);
      const next = prefilledSshConfigDisplayName({
        displayName: draft.displayName,
        lastPrefill: lastPrefillRef.current,
        alias,
      });
      if (next === null) return;
      lastPrefillRef.current = next;
      onFieldChange("displayName", next);
    },
    [draft.displayName, onFieldChange],
  );
}
