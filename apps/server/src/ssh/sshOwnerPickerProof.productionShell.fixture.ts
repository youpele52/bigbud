import { makeSshOwnerClientProductionShellClient } from "./sshOwnerClient.client.productionShell.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { ShellLeaseRole, ShellLeaseState } from "./sshOwnerClient.codec.shellLease.ts";
import {
  SshOwnerClientOwnerError,
  type SshOwnerClientOwnerErrorCode,
} from "./sshOwnerClient.codec.wire.ts";

/** How a fake owner lease settles after `pollsBeforeExit` running polls. */
export type FakeShellOutcome =
  | { readonly exit: number; readonly output: Uint8Array; readonly truncated?: boolean }
  | { readonly error: SshOwnerClientOwnerErrorCode };

interface FakeLease {
  readonly role: ShellLeaseRole;
  polls: number;
  killed: boolean;
}

const CHUNK = 1024 * 1024;
const key = (lease: Uint8Array) => Buffer.from(lease).toString("hex");

/**
 * A disposable in-memory owner with the Rust lease semantics: open answers
 * `running`, status polls settle after N polls, output is served in 1 MiB
 * chunks, close kills a running lease, a lease never answers another role, and
 * typed failures release the lease.
 */
export function makeFakeShellOwner(options: {
  readonly pollsBeforeExit?: number;
  readonly outcome: FakeShellOutcome;
}) {
  const leases = new Map<string, FakeLease>();
  const operations: SshOwnerClientOperation[] = [];
  const reply = (lease: Uint8Array, role: ShellLeaseRole, value: Partial<ShellLeaseState>) =>
    ({
      kind: "shell",
      value: { lease, role, phase: "running", ...value } as ShellLeaseState,
    }) satisfies Outcome;
  const execute = async (operation: SshOwnerClientOperation): Promise<Outcome> => {
    operations.push(operation);
    if (!("lease" in operation) || !(operation.lease instanceof Uint8Array))
      throw new SshOwnerClientOwnerError("operationDenied");
    const id = key(operation.lease);
    if (
      operation.kind === "runThreadShell" ||
      operation.kind === "runProviderWorkspaceShell" ||
      operation.kind === "runAcpCommand" ||
      operation.kind === "runAcpShell"
    ) {
      const role: ShellLeaseRole =
        operation.kind === "runThreadShell"
          ? "thread"
          : operation.kind === "runAcpCommand"
            ? "acp"
            : operation.kind === "runAcpShell"
              ? "acpShell"
              : "providerWorkspace";
      leases.set(id, { role, polls: 0, killed: false });
      return reply(operation.lease, role, {});
    }
    if (operation.kind !== "shellStatus" && operation.kind !== "shellClose")
      throw new SshOwnerClientOwnerError("operationDenied");
    const lease = leases.get(id);
    if (!lease || lease.role !== operation.role)
      throw new SshOwnerClientOwnerError("operationDenied");
    if (operation.kind === "shellClose") {
      lease.killed = true;
      leases.delete(id);
      return reply(operation.lease, lease.role, { phase: "closed" });
    }
    if (lease.polls < (options.pollsBeforeExit ?? 0)) {
      lease.polls += 1;
      return reply(operation.lease, lease.role, {});
    }
    if ("error" in options.outcome) {
      leases.delete(id);
      throw new SshOwnerClientOwnerError(options.outcome.error);
    }
    const { output, exit, truncated } = options.outcome;
    const chunk = output.subarray(operation.offset, operation.offset + CHUNK);
    return reply(operation.lease, lease.role, {
      phase: "exited",
      output: chunk,
      outputSize: output.length,
      exitCode: exit,
      truncated: truncated ?? false,
    } as Partial<ShellLeaseState>);
  };
  return {
    execute,
    operations,
    leases,
    client: makeSshOwnerClientProductionShellClient(execute),
  };
}
