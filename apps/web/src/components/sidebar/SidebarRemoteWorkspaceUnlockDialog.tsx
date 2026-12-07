import type { SidebarRemoteWorkspaceAddActionsOutput } from "./Sidebar.remoteWorkspaceAddActions.types";
import { SshKeyboardInteractiveDialog } from "../remote/SshKeyboardInteractiveDialog";
import { createRemoteWorkspaceExecutionTargetId } from "./Sidebar.remoteWorkspaces.logic";
import { SidebarUnlockSshKeyDialog } from "./SidebarUnlockSshKeyDialog";

type UnlockState = Pick<
  SidebarRemoteWorkspaceAddActionsOutput,
  | "remoteWorkspaceDraft"
  | "isRemoteWorkspaceUnlockDialogOpen"
  | "remoteWorkspaceUnlockMode"
  | "remoteWorkspaceUnlockKeyPath"
  | "remoteWorkspaceUnlockDetails"
  | "remoteWorkspaceUnlockPassphrase"
  | "remoteWorkspaceUnlockError"
  | "isUnlockingRemoteWorkspaceKey"
  | "closeRemoteWorkspaceUnlockDialog"
  | "requireRemoteWorkspaceHostTrust"
  | "setRemoteWorkspaceUnlockPassphrase"
  | "submitRemoteWorkspaceUnlock"
>;

/**
 * The remote-workspace picker's SSH unlock prompt. A password target logs in through the
 * server's own prompts (U26 keyboard-interactive: password, one-time code); host trust and key
 * passphrases keep the one-field dialog.
 */
export function SidebarRemoteWorkspaceUnlockDialog({ state: s }: { readonly state: UnlockState }) {
  const executionTargetId = createRemoteWorkspaceExecutionTargetId(s.remoteWorkspaceDraft);
  if (s.remoteWorkspaceUnlockMode === "password")
    return (
      <SshKeyboardInteractiveDialog
        open={s.isRemoteWorkspaceUnlockDialogOpen}
        executionTargetId={executionTargetId}
        externalError={s.remoteWorkspaceUnlockError}
        details={s.remoteWorkspaceUnlockDetails}
        onClose={s.closeRemoteWorkspaceUnlockDialog}
        onUnlocked={() => s.submitRemoteWorkspaceUnlock(true)}
        onHostTrustRequired={s.requireRemoteWorkspaceHostTrust}
      />
    );
  return (
    <SidebarUnlockSshKeyDialog
      open={s.isRemoteWorkspaceUnlockDialogOpen}
      executionTargetId={executionTargetId}
      keyPath={s.remoteWorkspaceUnlockKeyPath}
      details={s.remoteWorkspaceUnlockDetails}
      secret={s.remoteWorkspaceUnlockPassphrase}
      error={s.remoteWorkspaceUnlockError}
      isSubmitting={s.isUnlockingRemoteWorkspaceKey}
      onOpenChange={(open) => {
        if (!open) s.closeRemoteWorkspaceUnlockDialog();
      }}
      onSecretChange={s.setRemoteWorkspaceUnlockPassphrase}
      onSubmit={() => void s.submitRemoteWorkspaceUnlock()}
    />
  );
}
