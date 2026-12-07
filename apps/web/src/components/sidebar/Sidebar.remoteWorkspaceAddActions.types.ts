import type { Project } from "../../models/types";
import type { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import type {
  RemoteWorkspaceConnectionSource,
  RemoteWorkspaceDraft,
  RequestRemoteWorkspaceUnlock,
  UpdateRemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";
import type {
  CreateProjectInput,
  CreateProjectResult,
  RemoteWorkspaceFieldErrors,
} from "./Sidebar.projectAddActions.helpers";

export interface UseSidebarRemoteWorkspaceAddActionsInput {
  readonly createProject: (input: CreateProjectInput) => Promise<CreateProjectResult>;
  readonly isAddingProject: boolean;
}

export type SidebarRemoteAgentInstallRequest = {
  readonly candidate: RemoteWorkspaceDraft;
  readonly executionTargetId: string;
  readonly targetLabel: string;
} & (
  | { readonly kind: "install" }
  | {
      readonly kind: "upgrade";
      readonly currentVersion: string;
      readonly targetVersion: string;
    }
);

export interface SidebarRemoteWorkspaceAddActionsOutput {
  readonly remoteWorkspaceDialogMode: "add" | "edit";
  readonly remoteWorkspaceEditingProjectId: ProjectId | null;
  readonly isRemoteWorkspaceDialogOpen: boolean;
  readonly remoteWorkspaceDraft: RemoteWorkspaceDraft;
  readonly remoteWorkspaceFieldErrors: RemoteWorkspaceFieldErrors;
  readonly remoteWorkspaceError: string | null;
  readonly remoteWorkspaceVerificationMessage: string | null;
  readonly isVerifyingRemoteWorkspace: boolean;
  readonly isSavingRemoteWorkspace: boolean;
  readonly openRemoteWorkspaceDialog: () => void;
  readonly openRemoteWorkspaceEditDialog: (project: Project) => void;
  readonly closeRemoteWorkspaceDialog: () => void;
  readonly updateRemoteWorkspaceDraft: UpdateRemoteWorkspaceDraft;
  readonly adoptRemoteWorkspaceConnectionSource: (source: RemoteWorkspaceConnectionSource) => void;
  /** Opens the unlock prompt for an SSH lock error; the continuation runs after unlocking. */
  readonly requestRemoteWorkspaceUnlock: RequestRemoteWorkspaceUnlock;
  readonly submitRemoteWorkspaceDialog: () => Promise<void>;
  /** Save's inline agent install: downloading, then connecting (blue progress). */
  readonly remoteAgentInstallProgress:
    | import("./Sidebar.remoteWorkspaceAgentInstall").RemoteAgentInstallProgress
    | null;
  /** Set after a failed inline install so the manual remote command opens expanded. */
  readonly remoteAgentManualInstallTarget: string | null;
  readonly isRemoteWorkspaceUnlockDialogOpen: boolean;
  readonly remoteWorkspaceUnlockMode: import("../../lib/ssh").SshAuthMode | null;
  readonly remoteWorkspaceUnlockKeyPath: string;
  readonly remoteWorkspaceUnlockDetails:
    | import("@bigbud/contracts/server/server.sshErrorDetails").SshErrorDetails
    | null;
  readonly remoteWorkspaceUnlockPassphrase: string;
  readonly remoteWorkspaceUnlockError: string | null;
  readonly isUnlockingRemoteWorkspaceKey: boolean;
  readonly closeRemoteWorkspaceUnlockDialog: () => void;
  /** The keyboard-interactive login needs the host key confirmed first: show host trust. */
  readonly requireRemoteWorkspaceHostTrust: (cause: unknown) => boolean;
  readonly setRemoteWorkspaceUnlockPassphrase: (passphrase: string) => void;
  /** `true` after a keyboard-interactive login (U26) already unlocked the target. */
  readonly submitRemoteWorkspaceUnlock: (authenticated?: boolean) => Promise<void>;
}
