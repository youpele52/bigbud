import * as Schema from "effect/Schema";
import { ProjectId } from "../core/baseSchemas";
import { RemoteBackendRelayProfileId } from "./remoteBackendRelay";

const Text = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));

/**
 * The saved SSH destination a backend was deployed to. `host` is the host name or ssh-config
 * alias exactly as saved in the workspace target; clients match hosts by host, user and port.
 */
export const RemoteBackendHostIdentity = Schema.Struct({
  host: Text(255),
  user: Schema.optional(Text(255)),
  port: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9]{1,5}$/))),
});
export type RemoteBackendHostIdentity = typeof RemoteBackendHostIdentity.Type;

/** The backend unit's state from the host's `backend status`; `unknown` before or after a failed
 * check. `not-installed`: the host no longer has this backend's service. */
export const RemoteBackendRunState = Schema.Literals([
  "running",
  "starting",
  "stopped",
  "needs-repair",
  "not-installed",
  "unknown",
]);
export type RemoteBackendRunState = typeof RemoteBackendRunState.Type;

export const RemoteBackendDetails = Schema.Struct({
  profileId: RemoteBackendRelayProfileId,
  label: Text(256),
  /** The SSH remote-agent target the backend was deployed through. */
  executionTargetId: Text(1024),
  host: RemoteBackendHostIdentity,
  /** Graph version this computer deployed; a later update from the backend window can differ. */
  version: Text(128),
  /** Boot startup as chosen at install (D8). */
  bootEnabled: Schema.Boolean,
  installedAt: Text(64),
  runState: RemoteBackendRunState,
  /** ISO time of the last host check in this app session; absent before the first check. */
  checkedAt: Schema.optional(Text(64)),
  /** Value-free reason the last check failed; absent after a successful check. */
  checkMessage: Schema.optional(Text(512)),
});
export type RemoteBackendDetails = typeof RemoteBackendDetails.Type;

export const RemoteBackendDetailsInput = Schema.Struct({
  /** true: check the host(s) over SSH now. false: answer from known state, no SSH. */
  refresh: Schema.Boolean,
  /** Refresh only this backend; the result still lists every backend. */
  profileId: Schema.optional(RemoteBackendRelayProfileId),
});
export type RemoteBackendDetailsInput = typeof RemoteBackendDetailsInput.Type;

export const RemoteBackendDetailsResult = Schema.Struct({
  backends: Schema.Array(RemoteBackendDetails).check(Schema.isMaxLength(64)),
});
export type RemoteBackendDetailsResult = typeof RemoteBackendDetailsResult.Type;

export const RemoteBackendStopInput = Schema.Struct({ profileId: RemoteBackendRelayProfileId });
export type RemoteBackendStopInput = typeof RemoteBackendStopInput.Type;

export const RemoteBackendStopResult = Schema.Struct({
  profileId: RemoteBackendRelayProfileId,
  runState: RemoteBackendRunState,
});
export type RemoteBackendStopResult = typeof RemoteBackendStopResult.Type;

export class RemoteBackendManagementError extends Schema.TaggedErrorClass<RemoteBackendManagementError>()(
  "RemoteBackendManagementError",
  {
    code: Schema.Literals(["unavailable", "not-found", "not-installed", "busy", "failed"]),
    message: Schema.String,
  },
) {}

export const WorkspaceRuntimeMode = Schema.Literals(["laptop-runtime", "remote-runtime"]);
export type WorkspaceRuntimeMode = typeof WorkspaceRuntimeMode.Type;

/**
 * Convert the folder of one of this backend's projects to another runtime mode (decision 8).
 * Conversion moves no history: this backend's projects and threads stay where they are but can
 * no longer start turns in the folder; the new mode's backend starts its own projects.
 */
export const WorkspaceModeConvertInput = Schema.Struct({
  projectId: ProjectId,
  targetMode: WorkspaceRuntimeMode,
});
export type WorkspaceModeConvertInput = typeof WorkspaceModeConvertInput.Type;

export const WorkspaceModeConvertResult = Schema.Struct({
  outcome: Schema.Literals(["converted", "already"]),
  mode: WorkspaceRuntimeMode,
  /** The folder on the workspace host, for opening it in the new mode's backend. */
  workspaceRoot: Text(4096),
});
export type WorkspaceModeConvertResult = typeof WorkspaceModeConvertResult.Type;

export class WorkspaceModeConvertError extends Schema.TaggedErrorClass<WorkspaceModeConvertError>()(
  "WorkspaceModeConvertError",
  {
    code: Schema.Literals([
      "not-found",
      "unsupported",
      "not-holder",
      "busy",
      "changed",
      "unavailable",
    ]),
    message: Schema.String,
  },
) {}
