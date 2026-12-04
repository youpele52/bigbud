import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE } from "@bigbud/contracts/constants/remoteBackend.constant.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import {
  RemoteBackendManagementError,
  WorkspaceModeConvertError,
  type RemoteBackendDetailsInput,
  type RemoteBackendStopInput,
  type WorkspaceModeConvertInput,
} from "@bigbud/contracts/server/remoteBackendManagement.ts";

import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import { isRemoteBackendClientPlatformSupported } from "../remote-backend/clientPlatform.ts";
import { RemoteBackendManagement } from "../remote-backend/Services/RemoteBackendManagement.ts";
import { WorkspaceModeGate } from "../remote-backend/workspaceMode.gate.ts";
import { convertWorkspaceModeForProject } from "../remote-backend/workspaceMode.convertRpc.ts";
import { ServerConfig } from "../startup/config.ts";
import type { TerminalManagerShape } from "../terminal/Services/Manager.ts";

/**
 * Remote backend details and stop (laptop only, like deployment: D7) and workspace-mode
 * conversion (any backend that holds a folder's mode). A Windows client refuses all three
 * (decision 2026-11-27).
 */
export const makeWsRpcRemoteBackendManagementHandlers = Effect.fn(
  "makeWsRpcRemoteBackendManagementHandlers",
)(function* (
  context: {
    readonly orchestrationEngine: OrchestrationEngineShape;
    readonly terminalManager: TerminalManagerShape | undefined;
  },
  platform: NodeJS.Platform = process.platform,
) {
  const config = yield* ServerConfig;
  const management = yield* Effect.serviceOption(RemoteBackendManagement);
  const gate = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceModeGate));
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const supported = isRemoteBackendClientPlatformSupported(platform);
  const local = config.mode !== "remote" && Boolean(config.authToken);

  const manage = <A>(
    method: string,
    operation: (service: Option.Option.Value<typeof management>, signal: AbortSignal) => Promise<A>,
  ) =>
    observeRpcEffect(
      method,
      Effect.tryPromise({
        try: (signal) => {
          if (!supported)
            throw new RemoteBackendManagementError({
              code: "unavailable",
              message: REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE,
            });
          if (!local || Option.isNone(management))
            throw new RemoteBackendManagementError({
              code: "unavailable",
              message: "Remote backend management requires the authenticated local backend.",
            });
          return operation(management.value, signal);
        },
        catch: (error) =>
          Schema.is(RemoteBackendManagementError)(error)
            ? error
            : new RemoteBackendManagementError({
                code: "unavailable",
                message: "The remote backend operation failed.",
              }),
      }),
      { "rpc.aggregate": "server" },
    );

  return {
    [WS_METHODS.serverGetRemoteBackendDetails]: (input: RemoteBackendDetailsInput) =>
      manage(WS_METHODS.serverGetRemoteBackendDetails, (service, signal) =>
        service.getRemoteBackendDetails(input, signal),
      ),
    [WS_METHODS.serverStopRemoteBackend]: (input: RemoteBackendStopInput) =>
      manage(WS_METHODS.serverStopRemoteBackend, (service, signal) =>
        service.stopRemoteBackend(input, signal),
      ),
    [WS_METHODS.serverConvertWorkspaceMode]: (input: WorkspaceModeConvertInput) =>
      observeRpcEffect(
        WS_METHODS.serverConvertWorkspaceMode,
        supported
          ? convertWorkspaceModeForProject(input, {
              engine: context.orchestrationEngine,
              gate,
              sql,
              terminal: context.terminalManager,
            })
          : Effect.fail(
              new WorkspaceModeConvertError({
                code: "unavailable",
                message: REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE,
              }),
            ),
        { "rpc.aggregate": "server" },
      ),
  };
});
