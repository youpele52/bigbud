/**
 * Workspace kind and status resolution shared by every web and mobile-web workspace icon.
 *
 * - `local`: a project on the machine running this bigbud backend (laptop icon).
 * - `remote`: an SSH/remote workspace driven by this bigbud (computer-cloud icon + reachability).
 * - `remote-backend`: a project served by a remote backend in a bound window (server icon +
 *   that window's backend connection).
 *
 * @module workspaceKind
 */
import { isLocalExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";

export type WorkspaceKind = "local" | "remote" | "remote-backend";
/** `ok` green, `pending` amber, `failed` red, `none` no status dot. */
export type WorkspaceKindStatus = "ok" | "pending" | "failed" | "none";

export function resolveWorkspaceKind(input: {
  readonly workspaceExecutionTargetId: string | null | undefined;
  readonly isBoundBackendWindow: boolean;
}): WorkspaceKind {
  if (input.isBoundBackendWindow) return "remote-backend";
  return isLocalExecutionTargetId(input.workspaceExecutionTargetId) ? "local" : "remote";
}

export type RemoteReachability = "connected" | "connecting" | "disconnected" | "paused";

export function resolveWorkspaceKindStatus(
  input:
    | { readonly kind: "local" }
    | { readonly kind: "remote"; readonly reachability: RemoteReachability | null }
    | { readonly kind: "remote-backend"; readonly backendConnected: boolean },
): WorkspaceKindStatus {
  switch (input.kind) {
    case "local":
      return "none";
    case "remote":
      if (input.reachability === null) return "none";
      if (input.reachability === "connected") return "ok";
      return input.reachability === "connecting" ? "pending" : "failed";
    case "remote-backend":
      return input.backendConnected ? "ok" : "failed";
  }
}
