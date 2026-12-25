import { makeRemoteBackendRelayRoute } from "../remote-backend/clientRelay.route.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Scope from "effect/Scope";
import { randomUUID } from "node:crypto";
import { WsRpcGroup } from "@bigbud/contracts";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization } from "effect/rpc";

import { ServerConfig } from "../startup/config";
import { makeWsRpcContext } from "./wsRpcContext";
import { makeWsRpcAutomationHandlers } from "./wsRpcHandlers.automation";
import { makeWsRpcGitTerminalHandlers } from "./wsRpcHandlers.gitTerminal";
import { makeWsRpcTerminalSessionHandlers } from "./wsRpcHandlers.terminalSession";
import { makeWsRpcTerminalLifecycleHandlers } from "./wsRpcHandlers.terminalLifecycle";
import { makeWsRpcTerminalAgentHookHandlers } from "./wsRpcHandlers.terminalAgentHooks";
import { makeWsRpcWorktreeHandlers } from "./wsRpcHandlers.worktrees.ts";
import { makeWsRpcKanbanHandlers } from "./wsRpcHandlers.kanban";
import { makeWsRpcNotesHandlers } from "./wsRpcHandlers.notes";
import { makeWsRpcTeachHandlers } from "./wsRpcHandlers.teach";
import { makeWsRpcUsageHandlers } from "./wsRpcHandlers.usage";
import { makeWsRpcSubagentHandlers } from "./wsRpcHandlers.subagents";
import { makeWsRpcProviderControlsHandlers } from "./wsRpcHandlers.providerControls";
import { makeWsRpcOrchestrationServerHandlers } from "./wsRpcHandlers.orchestrationServer";
import { makeWsRpcBrowserHandlers } from "./wsRpcHandlers.browser";
import { makeWsRpcConnectionDiagnosticsHandlers } from "./wsRpcHandlers.connectionDiagnostics.ts";
import { makeWsRpcComputerUseHandlers } from "./wsRpcHandlers.computerUse.ts";
import { makeWsRpcCopilotRuntimeHandlers } from "./wsRpcHandlers.copilotRuntime.ts";
import { makeWsRpcPeerPairingHandlers } from "./wsRpcHandlers.peerPairing.ts";
import { makeWsRpcDatabaseCompactionHandlers } from "./wsRpcHandlers.databaseCompaction.ts";
import { makeWsRpcBackendDrainHandlers } from "./wsRpcHandlers.backendDrain.ts";
import { makeWsRpcSshOwnerAdmissionHandlers } from "./wsRpcHandlers.sshOwnerAdmission.ts";
import { makeWsRpcSshConnectionStateHandlers } from "./wsRpcHandlers.sshConnectionState.ts";
import { makeWsRpcMomentsHandlers } from "./wsRpcHandlers.moments.ts";
import { makeWsRpcMetadataWarningHandlers } from "./wsRpcHandlers.metadataWarnings.ts";
import { makeWsRpcSearchHandlers } from "./wsRpcHandlers.search.ts";
import { makeWsRpcTerminalCommandSuggestionHandlers } from "./wsRpcHandlers.terminalCommandSuggestions.ts";
import { makeWsRpcTransferHandlers } from "./wsRpcHandlers.transfer.ts";
import { makeWsRpcBrowserUploadHandlers } from "./wsRpcHandlers.transfer.browserUpload.ts";
import { makeWsRpcRemoteBackendDeploymentHandlers } from "./wsRpcHandlers.remoteBackendDeployment.ts";
import { makeWsRpcRemoteBackendManagementHandlers } from "./wsRpcHandlers.remoteBackendManagement.ts";
import { makeWsRpcRemoteHostProvidersHandlers } from "./wsRemoteHostProviders.ts";
import { makeWsRpcRemoteBackendUpdateHandlers } from "./wsRpcHandlers.remoteBackendUpdate.ts";
import { makeTerminalHelperAuthority, makeTerminalHelperHandlers } from "./wsTerminalHelper.ts";
import { makeRuntimeUpdateSetupAuthority } from "../remote-backend/runtimeUpdate.authority.ts";
import { makeWsRpcProviderProvisioningHandlers } from "./wsRpcHandlers.providerProvisioning.ts";
import { makeProviderProvisioningAuthority } from "../provider-provisioning/provisionAuthority.ts";
import {
  isTrustedRetentionMutationOrigin,
  makeRetentionMutationAuthorization,
} from "./wsRetentionMutationAuthorization.ts";
import { largeRpcGroupLayer } from "./ws.layer.ts";
import type { BootstrapCommandLock } from "./wsBootstrap.lock.ts";
import { makeWsRpcHttpEffectWithSshMonitorCleanup } from "./wsSshMonitor.protocol.ts";
import { forgetSshMonitorInstance } from "../ssh/sshMonitor.connections.ts";
import { makeWsRpcWorkspaceAccessHandlers } from "./wsRpcHandlers.workspaceAccess.ts";
import { makeWsRpcWorkspaceIsolationHandlers } from "./wsRpcHandlers.workspaceIsolation.ts";
import { makeWorkspaceAccessAuthority } from "./wsWorkspaceAccessAuthority.ts";
import { authorizeWebsocketRpcConnection } from "./wsConnectionAuthorization.ts";
import { withWsSshOwnerProductionWorkspace } from "./wsSshOwnerProduction.workspace.ts";
import {
  makeBrowserUploadPeerAuthority,
  makeTransferPeerAuthority,
} from "./wsTransferPeerAuthority.ts";
import { initializeProductionSshGuardedWriteJournal } from "../persistence/Layers/SshOwnerGuardedWriteJournal.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";

const retentionMutationAuthorization = makeRetentionMutationAuthorization();

/** W2 T-files: Files for SSH targets run over the live owner. */
const withProductionWorkspace = Effect.fn("withProductionWorkspace")(function* <
  C extends Parameters<typeof withWsSshOwnerProductionWorkspace>[0],
>(base: C) {
  // A journal that cannot open leaves guarded saves refused, never unguarded.
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const journal = sql
    ? Option.getOrUndefined(
        yield* initializeProductionSshGuardedWriteJournal(sql).pipe(Effect.option),
      )
    : undefined;
  const production = withWsSshOwnerProductionWorkspace(base, journal ? { journal } : {});
  return {
    ...base,
    workspaceMutations: production.workspaceMutations,
    workspaceRuntime: yield* production.workspaceRuntime.pipe(Effect.provide(WorkspacePathsLive)),
  };
});

const makeWsRpcLayer = (
  withBootstrapCommandLock: BootstrapCommandLock,
  worktreeScope: Scope.Scope,
  monitorInstanceId: string,
  relayHandlers: Awaited<
    Effect.Success<ReturnType<typeof makeRemoteBackendRelayRoute>>
  >["handlers"],
) =>
  largeRpcGroupLayer(
    WsRpcGroup,
    Effect.gen(function* () {
      const base = yield* makeWsRpcContext(withBootstrapCommandLock, monitorInstanceId);
      const context = yield* withProductionWorkspace(base);
      const computerUseHandlers = yield* makeWsRpcComputerUseHandlers(context);
      const databaseCompactionHandlers = yield* makeWsRpcDatabaseCompactionHandlers;
      const metadataWarningHandlers = yield* makeWsRpcMetadataWarningHandlers;
      const searchHandlers = yield* makeWsRpcSearchHandlers;
      const momentsHandlers = yield* makeWsRpcMomentsHandlers;
      const commandSuggestionHandlers = yield* makeWsRpcTerminalCommandSuggestionHandlers(
        context.terminalManager,
      );
      const projectionProjects = Option.getOrUndefined(context.projectionProjectRepository);
      const transferResolverContext = {
        ...context,
        projectionProjectRepository: projectionProjects,
      };
      const transferHandlers = yield* makeWsRpcTransferHandlers(transferResolverContext);
      const browserUploadHandlers = yield* makeWsRpcBrowserUploadHandlers(transferResolverContext);
      const deploymentHandlers = yield* makeWsRpcRemoteBackendDeploymentHandlers();
      const runtimeUpdateHandlers = yield* makeWsRpcRemoteBackendUpdateHandlers();
      const managementHandlers = yield* makeWsRpcRemoteBackendManagementHandlers(context);

      // Grouped: one spread chain over every handler set is too deep for TS (TS2589).
      const terminalHandlers = {
        ...makeTerminalHelperHandlers(context),
        ...makeWsRpcGitTerminalHandlers(context, worktreeScope),
        ...makeWsRpcTerminalSessionHandlers(context),
        ...makeWsRpcTerminalLifecycleHandlers(context),
        ...makeWsRpcTerminalAgentHookHandlers(projectionProjects),
        ...commandSuggestionHandlers,
      };

      const workspaceAccessHandlers = yield* makeWsRpcWorkspaceAccessHandlers(context);
      const workspaceIsolationHandlers = yield* makeWsRpcWorkspaceIsolationHandlers(context);
      const remoteHandlers = {
        ...workspaceAccessHandlers,
        ...workspaceIsolationHandlers,
        ...relayHandlers,
        ...deploymentHandlers,
        ...managementHandlers,
        ...runtimeUpdateHandlers,
        ...makeWsRpcSshOwnerAdmissionHandlers(),
        ...makeWsRpcSshConnectionStateHandlers(),
        ...makeWsRpcRemoteHostProvidersHandlers(),
        ...makeWsRpcBackendDrainHandlers(),
      };
      const appHandlers = {
        ...makeWsRpcCopilotRuntimeHandlers(context),
        ...makeWsRpcPeerPairingHandlers(),
        ...makeWsRpcProviderProvisioningHandlers(context),
        ...makeWsRpcAutomationHandlers(context),
        ...makeWsRpcOrchestrationServerHandlers(context),
        ...makeWsRpcBrowserHandlers(),
        ...makeWsRpcKanbanHandlers(context),
        ...makeWsRpcNotesHandlers(context),
      };
      const serviceHandlers = {
        ...makeWsRpcTeachHandlers(context),
        ...makeWsRpcUsageHandlers(context),
        ...makeWsRpcSubagentHandlers(context),
        ...makeWsRpcProviderControlsHandlers(context),
        ...makeWsRpcWorktreeHandlers(context, worktreeScope),
        ...makeWsRpcConnectionDiagnosticsHandlers(context),
        ...computerUseHandlers,
        ...databaseCompactionHandlers,
        ...metadataWarningHandlers,
        ...searchHandlers,
        ...momentsHandlers,
        ...transferHandlers,
        ...browserUploadHandlers,
      };

      return WsRpcGroup.of({
        ...terminalHandlers,
        ...remoteHandlers,
        ...appHandlers,
        ...serviceHandlers,
      });
    }),
  );

export const makeWebsocketRpcRouteLayer = (
  withBootstrapCommandLock: BootstrapCommandLock,
  /** Only the remote client Unix socket router sets this; it gates D10 setup authority. */
  options: { readonly remoteClientRouter?: boolean } = {},
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const workspaceAuthority = makeWorkspaceAccessAuthority();
      const helperAuthority = makeTerminalHelperAuthority();
      const setupAuthority = makeRuntimeUpdateSetupAuthority();
      const provisioningAuthority = makeProviderProvisioningAuthority();
      const transferPeerAuthority = makeTransferPeerAuthority();
      const browserUploadPeerAuthority = makeBrowserUploadPeerAuthority();
      // Own accepted mutations for the HTTP server's lifetime, not the temporary RPC layer build.
      const worktreeScope = yield* Effect.scope;
      const monitorInstanceId = randomUUID();
      yield* Scope.addFinalizer(
        worktreeScope,
        Effect.sync(() => forgetSshMonitorInstance(monitorInstanceId)),
      );
      const relay = yield* makeRemoteBackendRelayRoute(monitorInstanceId, worktreeScope);
      const wsRpcRuntimeLayer = Layer.mergeAll(
        makeWsRpcLayer(withBootstrapCommandLock, worktreeScope, monitorInstanceId, relay.handlers),
        RpcSerialization.layerJson,
        workspaceAuthority.layer,
        retentionMutationAuthorization.layer,
        helperAuthority.layer,
        setupAuthority.layer,
        provisioningAuthority.layer,
        transferPeerAuthority.layer,
        browserUploadPeerAuthority.layer,
      );
      const rpcWebSocketHttpEffect = yield* makeWsRpcHttpEffectWithSshMonitorCleanup(
        monitorInstanceId,
        relay.lifecycle,
      ).pipe(Effect.provide(wsRpcRuntimeLayer));

      return HttpRouter.add(
        "GET",
        "/ws",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const config = yield* ServerConfig;
          const authorization = authorizeWebsocketRpcConnection({
            mode: config.mode,
            authToken: config.authToken,
            url: request.url,
            headers: request.headers,
          });
          if (authorization !== "authorized")
            return HttpServerResponse.text("WebSocket connection unavailable", {
              status:
                authorization === "incompatible"
                  ? 426
                  : authorization === "invalid-url"
                    ? 400
                    : 401,
            });
          const trustedLocal =
            config.authToken !== undefined || isTrustedRetentionMutationOrigin(request.headers);
          const connection = {
            mode: config.mode,
            remoteClientRouter: options.remoteClientRouter === true,
            authorized: authorization === "authorized",
          };
          const transferPeerFacts = {
            mode: config.mode,
            remoteAddress: request.remoteAddress,
            headers: request.headers,
            remoteClientRouter: options.remoteClientRouter === true,
          };
          const authorizedHeaders = provisioningAuthority.authorizeHeaders(
            setupAuthority.authorizeHeaders(
              workspaceAuthority.authorizeHeaders(
                retentionMutationAuthorization.authorizeHeaders(
                  helperAuthority.authorizeHeaders(request.headers, {
                    ...connection,
                    remoteAddress: request.remoteAddress,
                    trustedLocal,
                  }),
                  trustedLocal,
                ),
                { ...connection, tokenRequired: Boolean(config.authToken) },
              ),
              connection,
            ),
            { ...connection, trustedLocal },
          );
          const requestWithAuthorization = request.modify({
            headers: browserUploadPeerAuthority.authorizeHeaders(
              transferPeerAuthority.authorizeHeaders(authorizedHeaders, transferPeerFacts),
              transferPeerFacts,
            ),
          });
          return yield* rpcWebSocketHttpEffect.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, requestWithAuthorization),
          );
        }),
      );
    }),
  );
