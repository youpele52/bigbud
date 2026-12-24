import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import { TerminalHelperSetupAuthority } from "@bigbud/contracts/server/rpc.remoteAgent.ts";
import { ServerInstallRemoteAgentError } from "@bigbud/contracts/server/server.ts";
import {
  ServerSetupTerminalHelperInput,
  type ServerSetupTerminalHelperResult,
} from "@bigbud/contracts/server/server.remoteAgentInstall.ts";
import { Effect, Layer, Option, Schema } from "effect";
import { Headers } from "effect/http";
import { isEligibleBrowserUploadPeer, type TransferPeerFacts } from "./wsTransferPeerAuthority.ts";
import { observeRpcEffect } from "../observability/RpcInstrumentation";
import { remoteAgentFailureMessage } from "../remote-agent/remoteAgentFailure.ts";
import type { RemoteAgentInstaller } from "../remote-agent/remoteAgentServerLayer.ts";
import { verifyProductionTarget } from "../ssh/sshOwnerProductionPicker.ts";
import { setupTerminalHelper } from "../terminal-host/terminalHelper.setup.ts";

const header = "x-bigbud-terminal-helper-setup";

export function makeTerminalHelperAuthority() {
  const capability = crypto.randomUUID();
  const authorizeHeaders = (
    headers: Headers.Headers,
    connection: Omit<TransferPeerFacts, "headers"> & {
      readonly mode: string;
      readonly remoteClientRouter: boolean;
      readonly authorized: boolean;
      readonly trustedLocal: boolean;
    },
  ) => {
    const sanitized = Headers.remove(headers, header);
    return connection.authorized &&
      connection.trustedLocal &&
      isEligibleBrowserUploadPeer({ ...connection, headers })
      ? Headers.set(sanitized, header, capability)
      : sanitized;
  };
  const layer = Layer.succeed(TerminalHelperSetupAuthority, (effect, options) =>
    Option.contains(Headers.get(options.headers, header), capability)
      ? effect
      : Effect.fail(
          new ServerInstallRemoteAgentError({
            message: "Terminal helper setup requires a trusted local connection.",
          }),
        ),
  );
  return { authorizeHeaders, layer };
}

const isSetupInput = Schema.is(ServerSetupTerminalHelperInput);
export const setupTerminalHelperEffect = Effect.fn("setupTerminalHelperEffect")(function* (
  input: ServerSetupTerminalHelperInput,
  installer?: RemoteAgentInstaller,
): Effect.fn.Return<ServerSetupTerminalHelperResult, ServerInstallRemoteAgentError> {
  if (!isSetupInput(input) || !installer) {
    return yield* new ServerInstallRemoteAgentError({
      message: "Terminal helper setup is unavailable for this target.",
    });
  }
  const { executionTargetId } = input;
  yield* Effect.tryPromise({
    try: async (signal) => {
      const verified = await verifyProductionTarget({ executionTargetId });
      signal.throwIfAborted();
      if (verified.executionTargetId !== executionTargetId) throw new Error("SSH target mismatch.");
      await setupTerminalHelper(executionTargetId, installer, signal);
    },
    catch: (cause) =>
      new ServerInstallRemoteAgentError({ message: remoteAgentFailureMessage(cause), cause }),
  });
  return { ready: true };
});

export function makeTerminalHelperHandlers(context: {
  readonly remoteAgentInstaller?: RemoteAgentInstaller | undefined;
}) {
  return {
    [WS_METHODS.serverSetupTerminalHelper]: (input: ServerSetupTerminalHelperInput) =>
      observeRpcEffect(
        WS_METHODS.serverSetupTerminalHelper,
        setupTerminalHelperEffect(input, context.remoteAgentInstaller),
        { "rpc.aggregate": "server" },
      ),
  };
}
