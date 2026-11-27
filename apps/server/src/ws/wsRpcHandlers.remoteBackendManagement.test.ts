import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE } from "@bigbud/contracts/constants/remoteBackend.constant.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import type { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationReadModel } from "@bigbud/contracts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { RemoteBackendManagement as RemoteBackendManagementShape } from "../remote-backend/management.ts";
import { RemoteBackendManagement } from "../remote-backend/Services/RemoteBackendManagement.ts";
import { ServerConfig, type ServerConfigShape } from "../startup/config.ts";
import { makeWsRpcRemoteBackendManagementHandlers } from "./wsRpcHandlers.remoteBackendManagement.ts";

const engine = {
  getReadModel: () =>
    Effect.succeed({ projects: [], threads: [] } as unknown as OrchestrationReadModel),
} as unknown as OrchestrationEngineShape;

const call = (
  method: "details" | "stop" | "convert",
  options: {
    readonly mode?: "desktop" | "remote";
    readonly authToken?: string | undefined;
    readonly platform?: NodeJS.Platform;
  } = {},
) => {
  const calls: string[] = [];
  const service: RemoteBackendManagementShape = {
    getRemoteBackendDetails: async () => {
      calls.push("details");
      return { backends: [] };
    },
    stopRemoteBackend: async (input) => {
      calls.push(`stop:${input.profileId}`);
      return { profileId: input.profileId, runState: "stopped" };
    },
  };
  const program = Effect.gen(function* () {
    const handlers = yield* makeWsRpcRemoteBackendManagementHandlers(
      { orchestrationEngine: engine, terminalManager: undefined },
      options.platform ?? "linux",
    );
    if (method === "details")
      return yield* Effect.result(
        handlers[WS_METHODS.serverGetRemoteBackendDetails]({ refresh: false }),
      );
    if (method === "stop")
      return yield* Effect.result(
        handlers[WS_METHODS.serverStopRemoteBackend]({ profileId: "rb-a" }),
      );
    return yield* Effect.result(
      handlers[WS_METHODS.serverConvertWorkspaceMode]({
        projectId: "p" as ProjectId,
        targetMode: "remote-runtime",
      }),
    );
  }).pipe(
    Effect.provideService(ServerConfig, {
      mode: options.mode ?? "desktop",
      authToken: "authToken" in options ? options.authToken : "token",
    } as unknown as ServerConfigShape),
    Effect.provideService(RemoteBackendManagement, service),
  );
  return Effect.runPromise(program).then((result) => ({ result, calls }));
};

it("details and stop delegate on the authenticated local backend only (D7)", async () => {
  expect(await call("details")).toMatchObject({ result: { _tag: "Success" }, calls: ["details"] });
  expect(await call("stop")).toMatchObject({
    result: { _tag: "Success", success: { runState: "stopped" } },
    calls: ["stop:rb-a"],
  });
  for (const options of [{ mode: "remote" as const }, { authToken: undefined }]) {
    const refused = await call("stop", options);
    expect(refused.calls).toEqual([]);
    expect(refused.result).toMatchObject({ _tag: "Failure", failure: { code: "unavailable" } });
  }
});

it("a Windows client refuses details, stop and conversion (decision 2026-11-27)", async () => {
  for (const method of ["details", "stop", "convert"] as const) {
    const refused = await call(method, { platform: "win32" });
    expect(refused.calls).toEqual([]);
    expect(refused.result).toMatchObject({
      _tag: "Failure",
      failure: { code: "unavailable", message: REMOTE_BACKEND_WINDOWS_CLIENT_UNAVAILABLE_MESSAGE },
    });
  }
});

it("conversion without a workspace-mode gate is a typed unavailable error", async () => {
  const result = await call("convert");
  expect(result.result).toMatchObject({
    _tag: "Failure",
    failure: { _tag: "WorkspaceModeConvertError", code: "unavailable" },
  });
});
