import {
  useRemoteBackendAvailability,
  useRemoteBackendInstall,
} from "../remote-backend/RemoteBackendInstall.hooks";
import { findRemoteBackendProfile } from "../remote-backend/RemoteBackendInstall.logic";
import {
  createRemoteWorkspaceExecutionTargetId,
  parseRemoteExecutionTarget,
  type RemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";

/** Where bigbud itself runs for this workspace. Not persisted on the project: "server" means the
 * workspace lives in the remote backend window bound to that host (remote-runtime mode). */
export type BigbudRuntimeLocation = "local" | "server";

/** Busy and notice key for the dialog's install action (Settings keys rows by target). */
export const REMOTE_WORKSPACE_BACKEND_KEY = "remote-workspace-dialog";

/** The host's remote-agent target, which remote backend install requires (D5); null without a host. */
export function remoteWorkspaceBackendTarget(draft: RemoteWorkspaceDraft): string | null {
  if (!draft.host.trim()) return null;
  const target = createRemoteWorkspaceExecutionTargetId({ ...draft, remoteTransport: "agent" });
  return parseRemoteExecutionTarget(target) ? target : null;
}

/** Advanced opens on its own when editing a workspace that does not use the default runtimes. */
export function hasNonDefaultRuntimeOptions(draft: RemoteWorkspaceDraft): boolean {
  return draft.providerRuntimeLocation !== "local";
}

/** The chosen host's backend state for "On the server"; lists profiles only while it is chosen. */
export function useRemoteWorkspaceBigbudRuntime(input: {
  readonly open: boolean;
  readonly draft: RemoteWorkspaceDraft;
  readonly location: BigbudRuntimeLocation;
}) {
  const availability = useRemoteBackendAvailability();
  const backend = useRemoteBackendInstall(
    input.open && input.location === "server" && availability === "available",
  );
  const target = remoteWorkspaceBackendTarget(input.draft);
  const hostLabel = target ? (parseRemoteExecutionTarget(target)?.host ?? "") : "";
  const profile =
    target && backend.profiles.status === "ready"
      ? findRemoteBackendProfile(backend.profiles.profiles, target)
      : null;
  const openBackend = async () => {
    if (!profile) return false;
    return backend.open(REMOTE_WORKSPACE_BACKEND_KEY, hostLabel, profile);
  };
  const install = (enableBoot: boolean) => {
    if (target)
      void backend.install({
        key: REMOTE_WORKSPACE_BACKEND_KEY,
        executionTargetId: target,
        hostLabel,
        enableBoot,
      });
  };
  return {
    availability,
    backend,
    target,
    hostLabel,
    profile,
    notice: backend.notices[REMOTE_WORKSPACE_BACKEND_KEY],
    busy: backend.busyKey !== null,
    install,
    openBackend,
  };
}
export type RemoteWorkspaceBigbudRuntime = ReturnType<typeof useRemoteWorkspaceBigbudRuntime>;
