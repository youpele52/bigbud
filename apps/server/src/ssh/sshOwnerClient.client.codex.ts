import {
  bindSshOwnerProviderScope,
  startCancellableSshOwnerProvider,
} from "./sshOwnerClient.client.providerLease.ts";
import type {
  CodexOwnerRuntime,
  CodexSshOwner,
} from "../codex/codexAppServerManager.process.remote.owner.ts";
import type { SshOwnerClientProviderFixture } from "./sshOwnerClient.codec.provider.ts";
import { makeSshOwnerDuplexClient } from "./sshOwnerClient.client.agentProxy.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

type Probe = CodexSshOwner["probeProvider"];

/** One exact Linux proof session. No home override, MCP config, or default-mode flags. */
export function makeSshOwnerCodexClient(
  targetId: string,
  fixture: SshOwnerClientProviderFixture | undefined,
  takeChannels: Parameters<typeof makeSshOwnerDuplexClient>[2],
  execute: Parameters<typeof makeSshOwnerDuplexClient>[3],
  probe: Probe,
): CodexSshOwner {
  const bound = (runtime: CodexOwnerRuntime) => {
    if (
      runtime.provider !== "codex" ||
      runtime.executionTargetId !== targetId ||
      runtime.homePath !== undefined
    ) {
      throw new SshOwnerClientOwnerError("operationDenied");
    }
    return bindSshOwnerProviderScope(fixture, runtime);
  };
  const open = makeSshOwnerDuplexClient<CodexOwnerRuntime>(
    targetId,
    (runtime) => ({ kind: "openSshOwnerCodex", ...bound(runtime) }),
    takeChannels,
    execute,
  );
  return {
    async probeProvider(runtime, signal) {
      bound(runtime);
      signal.throwIfAborted();
      const result = await probe(runtime, signal);
      signal.throwIfAborted();
      return result;
    },
    startProvider(runtime) {
      if (runtime.enableDefaultModeUserInput) throw new SshOwnerClientOwnerError("invalidOperands");
      bound(runtime);
      return startCancellableSshOwnerProvider("Codex", (signal) => open(runtime, signal));
    },
  };
}
