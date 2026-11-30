import type { RemoteAgentProxyLease } from "../remote-agent/remoteAgentConnection.owner.ts";
import type {
  SshOwnerClientProviderFixture,
  SshOwnerProviderScope,
} from "./sshOwnerClient.codec.provider.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import { invalid, SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

export function bindSshOwnerProviderScope(
  fixture: SshOwnerClientProviderFixture | undefined,
  runtime: Omit<SshOwnerProviderScope, "cwd"> & { readonly cwd?: string },
) {
  if (
    !fixture ||
    runtime.threadId !== fixture.threadId ||
    runtime.sessionEpoch !== fixture.sessionEpoch ||
    runtime.cwd !== fixture.cwd ||
    runtime.binaryPath !== fixture.binaryPath
  ) {
    throw new SshOwnerClientOwnerError("operationDenied");
  }
  const { threadId, sessionEpoch, cwd, binaryPath } = fixture;
  return { threadId, sessionEpoch, cwd, binaryPath };
}

/** Return the cancellation handle before any native pipe can be consumed. */
export function startCancellableSshOwnerProvider(
  name: "Codex" | "Pi",
  open: (signal: AbortSignal) => Promise<RemoteAgentProxyLease>,
) {
  const controller = new AbortController();
  const cancelled = new Error(`${name} proof start cancelled`);
  const acquiring = Promise.resolve().then(() => open(controller.signal));
  const ready = acquiring.then((lease) => {
    const exit = lease.exit.then((result) => {
      if (result.code !== null) return { kind: "exited" as const, code: result.code };
      if (result.signal) return { kind: "signaled" as const, signal: result.signal };
      throw new SshOwnerClientOwnerError("outcomeUnknown");
    });
    void exit.catch(() => {});
    return { ...lease.pipes, exit };
  });
  void ready.catch(() => {});
  let cancellation: Promise<void> | undefined;
  return {
    ready,
    cancel: () =>
      (cancellation ??= (async () => {
        controller.abort(cancelled);
        try {
          const lease = await acquiring;
          await lease.close({ mode: "terminate", timeoutMs: 2_000 });
        } catch (error) {
          if (error !== cancelled) throw error;
        }
      })()),
  };
}

export function makeSshOwnerProviderProbe(
  targetId: string,
  execute: (operation: SshOwnerClientOperation) => Promise<Exclude<Outcome, { kind: "error" }>>,
) {
  return async (
    provider: "codex" | "pi",
    {
      executionTargetId,
      threadId,
      sessionEpoch,
      cwd,
      binaryPath,
    }: SshOwnerProviderScope & { executionTargetId: string },
  ) => {
    if (executionTargetId !== targetId) throw new SshOwnerClientOwnerError("invalidOperands");
    const outcome = await execute({
      kind: provider === "codex" ? "probeSshOwnerCodex" : "probeSshOwnerPi",
      threadId,
      sessionEpoch,
      cwd,
      binaryPath,
    });
    if (outcome.kind !== "proofCodexVersion" && outcome.kind !== "proofPiVersion") return invalid();
    const { code, stdout, stderr } = outcome.value;
    return { status: code, stdout, stderr };
  };
}
