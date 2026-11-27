import type { SidebarRemoteWorkspaceAddActionsOutput } from "./Sidebar.remoteWorkspaceAddActions.types";
import { SshKeyboardInteractiveDialog } from "../remote/SshKeyboardInteractiveDialog";
import { createRemoteWorkspaceExecutionTargetId } from "./Sidebar.remoteWorkspaces.logic";
import { SidebarUnlockSshKeyDialog } from "./SidebarUnlockSshKeyDialog";

type UnlockState = Pick<
  SidebarRemoteWorkspaceAddActionsOutput,
  | "remoteWorkspaceDialogMode"
  | "remoteWorkspaceDraft"
  | "isRemoteWorkspaceUnlockDialogOpen"
  | "remoteWorkspaceUnlockMode"
  | "remoteWorkspaceUnlockKeyPath"
  | "remoteWorkspaceUnlockPassphrase"
  | "remoteWorkspaceUnlockError"
  | "isUnlockingRemoteWorkspaceKey"
  | "closeRemoteWorkspaceUnlockDialog"
  | "setRemoteWorkspaceUnlockPassphrase"
  | "submitRemoteWorkspaceUnlock"
>;

/**
 * The remote-workspace picker's SSH unlock prompt. A password target logs in through the
 * server's own prompts (U26 keyboard-interactive: password, one-time code); host trust and key
 * passphrases keep the one-field dialog.
 */
export function SidebarRemoteWorkspaceUnlockDialog({ state: s }: { readonly state: UnlockState }) {
  if (s.remoteWorkspaceUnlockMode === "password")
    return (
      <SshKeyboardInteractiveDialog
        open={s.isRemoteWorkspaceUnlockDialogOpen}
        executionTargetId={createRemoteWorkspaceExecutionTargetId(s.remoteWorkspaceDraft)}
        label={s.remoteWorkspaceUnlockKeyPath}
        externalError={s.remoteWorkspaceUnlockError}
        onClose={s.closeRemoteWorkspaceUnlockDialog}
        onUnlocked={() => s.submitRemoteWorkspaceUnlock(true)}
      />
    );
  return (
    <SidebarUnlockSshKeyDialog
      open={s.isRemoteWorkspaceUnlockDialogOpen}
      keyPath={s.remoteWorkspaceUnlockKeyPath}
      description={
        <>
          bigbud needs the passphrase for{" "}
          <span className="break-all font-light">&quot;{s.remoteWorkspaceUnlockKeyPath}&quot;</span>{" "}
          before it can verify and {s.remoteWorkspaceDialogMode === "edit" ? "update" : "add"} this
          remote workspace.
        </>
      }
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
