import { isWithinRemoteWorkspaceRoot } from "@bigbud/shared/remoteWorkspaceRoot";
import { posix } from "node:path";
import { Readable } from "node:stream";

import type { SshOwnerClientTerminalClient } from "../ssh/sshOwnerClient.client.terminal.ts";
import { AcpTerminalOwnerError, type AcpOwnerCommand } from "./remoteWorkspaceAcpTerminal.owner.ts";

export interface AcpTerminalCwdObservation {
  readonly kind: "cwd-observation";
  /** A fresh, finite result for this approval. EOF is not a remote process exit. */
  readonly output: Readable;
}

export interface AcpTerminalCwdObserver {
  /** Trusted dispatch only, after validating and consuming the one-time launch approval. */
  readonly observeAcpCwd: (
    approved: AcpOwnerCommand,
    signal: AbortSignal,
  ) => Promise<AcpTerminalCwdObservation>;
}

type AcpTerminalCwdClient = Pick<SshOwnerClientTerminalClient, "probeSshOwnerTerminalCwd">;

interface AcpTerminalCwdObserverOptions {
  readonly targetId: string;
  readonly workspaceRoot: string;
  /** Supplies the existing private owner session for exactly this fixture target and root. */
  readonly withOwner: <A>(
    targetId: string,
    use: (owner: AcpTerminalCwdClient) => Promise<A>,
  ) => Promise<A>;
}

export function validatedCwd(
  approved: AcpOwnerCommand,
  targetId: string,
  workspaceRoot: string,
): string {
  if (approved.operation !== "print-working-directory") {
    throw new AcpTerminalOwnerError("unsupported-command");
  }
  return validatedScope(approved, targetId, workspaceRoot);
}

/** Target and workspace-contained cwd of any approved ACP terminal operation. */
export function validatedScope(
  approved: AcpOwnerCommand,
  targetId: string,
  workspaceRoot: string,
): string {
  if (approved.executionTargetId !== targetId) {
    throw new AcpTerminalOwnerError("unsupported-target");
  }
  const { cwd } = approved;
  if (
    approved.workspaceRoot !== workspaceRoot ||
    !posix.isAbsolute(cwd) ||
    posix.normalize(cwd) !== cwd ||
    (cwd !== "/" && cwd.endsWith("/")) ||
    cwd.includes("\0") ||
    Buffer.byteLength(cwd) > 4096 ||
    !isWithinRemoteWorkspaceRoot(workspaceRoot, cwd)
  ) {
    throw new AcpTerminalOwnerError("unsupported-cwd");
  }
  return cwd;
}

export function makeAcpTerminalCwdObserver({
  targetId,
  workspaceRoot,
  withOwner,
}: AcpTerminalCwdObserverOptions): AcpTerminalCwdObserver {
  return {
    async observeAcpCwd(approved, signal) {
      signal.throwIfAborted();
      const cwd = validatedCwd(approved, targetId, workspaceRoot);

      const observed = await withOwner(targetId, (owner) => {
        // Admission may have waited in the shared owner's queue. Do not start a stale probe.
        signal.throwIfAborted();
        return owner.probeSshOwnerTerminalCwd(cwd);
      });
      // The probe is bounded by the existing session. Abort suppresses a late result without
      // closing the shared owner or pretending the observation is a cancellable process.
      signal.throwIfAborted();
      // The session correlates the reply to the request, owner epoch and target generation.
      // Rust verifies physical path equality; a different path is never an acceptable result.
      if (observed !== cwd) throw new AcpTerminalOwnerError("unsupported-cwd");
      return {
        kind: "cwd-observation",
        output: Readable.from([Buffer.from(`${observed}\n`, "utf8")], { objectMode: false }),
      };
    },
  };
}
