import type { PiOwnerRuntime, PiRpcOwner } from "../provider/Layers/Pi/RpcProcess.owner.ts";
import { PI_VERSION_PROBE_MAX_BYTES } from "../provider/Layers/Pi/RpcProcess.version.ts";
import { makeSshOwnerDuplexClient } from "./sshOwnerClient.client.agentProxy.ts";
import {
  bindSshOwnerProviderScope,
  startCancellableSshOwnerProvider,
} from "./sshOwnerClient.client.providerLease.ts";
import type { SshOwnerClientProviderFixture } from "./sshOwnerClient.codec.provider.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

/** Single Linux proof session. No session-file resume or caller-supplied launch settings. */
export function makeSshOwnerPiClient(
  targetId: string,
  fixture: SshOwnerClientProviderFixture | undefined,
  /** Configured remote executable for the product provider service, when bound. */
  serviceBinary: string | undefined,
  takeChannels: Parameters<typeof makeSshOwnerDuplexClient>[2],
  execute: Parameters<typeof makeSshOwnerDuplexClient>[3],
  probe: (
    runtime: PiOwnerRuntime & { cwd: string },
  ) => Promise<{ status: number; stdout: string; stderr: string }>,
): PiRpcOwner {
  const bound = (runtime: PiOwnerRuntime & { readonly sessionFile?: string }) => {
    if (runtime.provider !== "pi" || runtime.executionTargetId !== targetId) {
      throw new SshOwnerClientOwnerError("operationDenied");
    }
    if (serviceBinary !== undefined) {
      if (runtime.binaryPath !== serviceBinary || !runtime.cwd) {
        throw new SshOwnerClientOwnerError("operationDenied");
      }
      return {
        threadId: runtime.threadId,
        sessionEpoch: runtime.sessionEpoch,
        cwd: runtime.cwd,
        binaryPath: runtime.binaryPath,
        ...(runtime.sessionFile !== undefined ? { sessionFile: runtime.sessionFile } : {}),
      };
    }
    return bindSshOwnerProviderScope(fixture, runtime);
  };
  const open = makeSshOwnerDuplexClient<PiOwnerRuntime>(
    targetId,
    (runtime) => ({ kind: "openSshOwnerPi", ...bound(runtime) }),
    takeChannels,
    execute,
  );
  return {
    async probeProvider(runtime, signal) {
      signal.throwIfAborted();
      const scope = bound(runtime);
      const result = await probe({ ...runtime, cwd: scope.cwd });
      signal.throwIfAborted();
      if (
        result.status !== 0 ||
        Buffer.byteLength(result.stdout) > PI_VERSION_PROBE_MAX_BYTES ||
        Buffer.byteLength(result.stderr) > PI_VERSION_PROBE_MAX_BYTES
      ) {
        throw new SshOwnerClientOwnerError("operationDenied");
      }
      return result.stdout;
    },
    startProvider(runtime) {
      if (runtime.sessionFile !== undefined && serviceBinary === undefined) {
        throw new SshOwnerClientOwnerError("invalidOperands");
      }
      bound(runtime);
      return startCancellableSshOwnerProvider("Pi", (signal) =>
        open(
          {
            ...runtime,
            ...(runtime.sessionFile !== undefined ? { sessionFile: runtime.sessionFile } : {}),
          },
          signal,
        ),
      );
    },
  };
}
