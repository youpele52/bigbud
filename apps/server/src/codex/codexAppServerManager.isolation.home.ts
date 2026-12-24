import { isLocalExecutionTarget } from "../executionTargets.ts";
import { isRemoteAgentExecutionTarget } from "../remote-agent/remoteAgentTransport.ts";
import { destinationPath } from "../workspace-access/WorkspaceDestination.paths.ts";
import type { CodexAppServerStartSessionInput } from "./codexAppServerManager.types.ts";

/** An owner-revalidated location, not a file grant. Never read from native JSON or a resume cursor. */
export interface CodexRemoteHome {
  readonly executionTargetId: string;
  readonly cwd: string;
}

interface Location {
  readonly cwd?: string | undefined;
  readonly providerRuntimeExecutionTargetId?: string | undefined;
  readonly workspaceExecutionTargetId?: string | undefined;
  readonly executionTargetId?: string | undefined;
}

export function matchesIsolatedHome(
  location: Location,
  home: CodexRemoteHome | undefined,
): boolean {
  if (!home)
    return isLocalExecutionTarget(
      location.workspaceExecutionTargetId ?? location.executionTargetId,
    );
  return (
    location.providerRuntimeExecutionTargetId === "local" &&
    location.workspaceExecutionTargetId === home.executionTargetId &&
    (location.executionTargetId === undefined ||
      location.executionTargetId === home.executionTargetId) &&
    isRemoteAgentExecutionTarget(home.executionTargetId) &&
    location.cwd === home.cwd &&
    typeof home.cwd === "string" &&
    destinationPath(home.cwd, "linux") === home.cwd
  );
}

// Only the trusted adapter can tag an individual launch. Copying its fields cannot
// enable a remote home, and the marker never reaches Codex or the durable cursor.
const launches = new WeakMap<CodexAppServerStartSessionInput, CodexRemoteHome>();

export function authorizeIsolatedHome(
  input: CodexAppServerStartSessionInput,
  home: CodexRemoteHome | undefined,
) {
  if (!matchesIsolatedHome(input, home))
    throw new Error("Isolated Codex home was not revalidated.");
  if (home)
    launches.set(
      input,
      Object.freeze({ executionTargetId: home.executionTargetId, cwd: home.cwd }),
    );
  return input;
}

export function takeIsolatedHome(input: CodexAppServerStartSessionInput) {
  const home = launches.get(input);
  launches.delete(input);
  return home;
}
