import { Input } from "../ui/input";
import type {
  RemoteWorkspaceDraft,
  UpdateRemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";
import {
  FROM_SSH_CONFIG_NOTE,
  SshConfigInheritedField,
} from "./SidebarRemoteWorkspaceDialog.inheritedInput";
import {
  RemoteWorkspaceOptionButton,
  remoteWorkspaceInputClassName,
} from "./SidebarRemoteWorkspaceDialog.options";

const ONLY_THIS_KEY_NOTE = "When set, bigbud uses only this key for the connection.";

/** Manual mode shows this inline; SSH-config mode shows it in Advanced, with the config's
 * `IdentityFile` keys as the inherited key path (`identityFiles`). */
export function RemoteWorkspaceAuthenticationFields({
  draft,
  onFieldChange,
  identityFiles,
  showHeading = true,
}: {
  draft: RemoteWorkspaceDraft;
  onFieldChange: UpdateRemoteWorkspaceDraft;
  /** Set in SSH-config mode, possibly empty when the host sets no IdentityFile. */
  identityFiles?: ReadonlyArray<string>;
  /** Off when an enclosing group already titles the section. */
  showHeading?: boolean;
}) {
  const inheritedKey = identityFiles?.[0];
  const moreKeys = (identityFiles?.length ?? 0) - 1;
  return (
    <>
      <div className="space-y-2">
        {showHeading ? (
          <div className="text-xs font-medium text-foreground">Authentication</div>
        ) : null}
        <div aria-label="Authentication" className="grid gap-2 sm:grid-cols-2" role="group">
          <RemoteWorkspaceOptionButton
            active={draft.authMode === "ssh-key"}
            description={
              inheritedKey
                ? "Uses the key your SSH config sets for this host."
                : "Leave the key path blank to use your SSH agent or default identities."
            }
            label="SSH key"
            onClick={() => onFieldChange("authMode", "ssh-key")}
          />
          <RemoteWorkspaceOptionButton
            active={draft.authMode === "password"}
            description="Prompt for the SSH password when the remote target needs reconnecting."
            label="Password"
            onClick={() => onFieldChange("authMode", "password")}
          />
        </div>
      </div>

      {draft.authMode !== "ssh-key" ? null : identityFiles ? (
        <SshConfigInheritedField
          key={draft.host.trim()}
          id="remote-workspace-key"
          label="SSH key path"
          inheritedLabel="SSH key path (from IdentityFile)"
          value={draft.sshKeyPath}
          inherited={inheritedKey}
          inheritedNote={
            moreKeys > 0
              ? `${FROM_SSH_CONFIG_NOTE} · +${moreKeys} more from SSH config`
              : FROM_SSH_CONFIG_NOTE
          }
          ownNote={inheritedKey ? ONLY_THIS_KEY_NOTE : `Optional. ${ONLY_THIS_KEY_NOTE}`}
          onChange={(value) => onFieldChange("sshKeyPath", value)}
        />
      ) : (
        <label htmlFor="remote-workspace-key" className="block">
          <span className="text-xs font-medium text-foreground">SSH key path</span>
          <Input
            id="remote-workspace-key"
            className={remoteWorkspaceInputClassName}
            placeholder="Leave blank to use your SSH agent or defaults or e.g. ~/.ssh/id_ed25519"
            spellCheck={false}
            value={draft.sshKeyPath}
            onChange={(event) => onFieldChange("sshKeyPath", event.target.value)}
          />
          <p className="mt-1.5 text-muted-foreground text-xs leading-4">
            Optional. {ONLY_THIS_KEY_NOTE}
          </p>
        </label>
      )}
    </>
  );
}
