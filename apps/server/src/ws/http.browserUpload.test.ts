import { Effect, Layer, Redacted, ServiceMap, Stream } from "effect";
import { HttpRouter } from "effect/unstable/http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  REMOTE_BACKEND_CLIENT_RPC_REVISION_HEADER,
  REMOTE_BACKEND_CLIENT_RPC_REVISION,
} from "@bigbud/contracts/server/remoteBackendClientHandshake.ts";
import { MOBILE_GATEWAY_CREDENTIAL_HEADER } from "../mobile/mobileGatewayCredential.ts";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { RemoteAgentTransferProxy } from "../remote-agent/remoteAgentTransferProxy.ts";
import { ServerConfig } from "../startup/config.ts";
import { TransferManager } from "../transfer/TransferManager.ts";
import { makeBrowserUploadSessionRegistryTestLayer } from "../transfer/TransferBrowserUploadRegistry.ts";
import { WorkspaceRuntime } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { remoteClientAuthorizationLive } from "../remote-backend/clientRoutes.ts";
import { remoteMobileAuthorizationLive } from "../remote-backend/mobileRoutes.ts";
import {
  collectBoundedJsonBodyChunks,
  makeBrowserUploadHttpRoutesLayer,
} from "./http.browserUpload.ts";

const clientToken = "client-secret-012345678901234567890123";
const gatewayToken = "gateway-secret-012345678901234567890123";
const targetId = "ssh:host=upload-test";
const workspaceRoot = "/srv/upload-test";

const project = {
  projectId: "upload-project",
  title: "Upload project",
  providerRuntimeExecutionTargetId: targetId,
  workspaceExecutionTargetId: targetId,
  executionTargetId: targetId,
  workspaceRoot,
  workspaceKind: "external" as const,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletingAt: null,
  deletedAt: null,
};

async function makeApp(mode: "client" | "mobile") {
  const stateDir = await mkdtemp(join(tmpdir(), "browser-upload-http-"));
  const config = {
    mode: "remote" as const,
    stateDir,
    authToken: clientToken,
    ...(mode === "mobile"
      ? { remoteMobile: { gatewayCredential: Redacted.make(gatewayToken) } }
      : {}),
  };
  const configLayer = Layer.succeed(ServerConfig, config as never);
  const manager = {
    list: () => Effect.succeed([]),
    publication: () => Effect.void,
    subscribeAll: () => Effect.succeed(() => {}),
    startResolved: (spec: { transferId: string }) =>
      Effect.succeed({ transferId: spec.transferId }),
    cancel: () => Effect.void,
  };
  const runtime = {
    files: {
      listDirectory: () => Effect.succeed({ entries: [] }),
    },
  };
  const projects = { listAll: () => Effect.succeed([project]) };
  const proxy = {};
  const services = Layer.mergeAll(
    Layer.succeed(TransferManager, manager as never),
    makeBrowserUploadSessionRegistryTestLayer(),
    Layer.succeed(WorkspaceRuntime, runtime as never),
    Layer.succeed(ProjectionProjectRepository, projects as never),
    Layer.succeed(RemoteAgentTransferProxy, proxy as never),
  );
  const requestContext = ServiceMap.make(TransferManager, manager as never).pipe(
    ServiceMap.add(WorkspaceRuntime, runtime as never),
    ServiceMap.add(ProjectionProjectRepository, projects as never),
    ServiceMap.add(RemoteAgentTransferProxy, proxy as never),
    ServiceMap.add(ServerConfig, config as never),
  );
  const authorization =
    mode === "client" ? remoteClientAuthorizationLive : remoteMobileAuthorizationLive;
  const routes = makeBrowserUploadHttpRoutesLayer().pipe(
    Layer.provide(authorization),
    Layer.provide(services),
    Layer.provide(configLayer),
  );
  const app = HttpRouter.toWebHandler(routes, { disableLogger: true });
  const authHeaders =
    mode === "client"
      ? {
          authorization: `Bearer ${clientToken}`,
          [REMOTE_BACKEND_CLIENT_RPC_REVISION_HEADER]: String(REMOTE_BACKEND_CLIENT_RPC_REVISION),
        }
      : { [MOBILE_GATEWAY_CREDENTIAL_HEADER]: gatewayToken };
  const send = (request: Request) => app.handler(request, requestContext as never);
  return { app, authHeaders, send, stateDir };
}

describe("bounded upload JSON body accumulation", () => {
  it("collects many tiny chunks with one mutable accumulation buffer", async () => {
    const source = Array.from({ length: 12_000 }, (_, index) => Uint8Array.of(index % 251));
    const result = await Effect.runPromise(
      collectBoundedJsonBodyChunks(Stream.fromIterable(source)),
    );
    expect(result.parts).toHaveLength(source.length);
    expect(result.size).toBe(source.length);
    expect(result.parts[0]).toBe(source[0]);
    expect(result.parts.at(-1)).toBe(source.at(-1));
  });

  it("rejects pathological chunk counts while retaining the body cap", async () => {
    const source = Array.from({ length: 16_385 }, () => Uint8Array.of(1));
    await expect(
      Effect.runPromise(collectBoundedJsonBodyChunks(Stream.fromIterable(source))),
    ).rejects.toMatchObject({ status: 413 });
  });
});

const beginBody = {
  filename: "report.txt",
  size: 5,
  destination: { executionTargetId: targetId, workspaceRoot, relativePath: "." },
  placement: "tree",
};

describe.each(["client", "mobile"] as const)("authenticated %s HTTP browser upload", (mode) => {
  it("denies missing or wrong outer credentials", async () => {
    const { app, send, stateDir } = await makeApp(mode);
    try {
      const response = await send(
        new Request("http://upstream.invalid/api/transfers/browser-upload/begin", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(beginBody),
        }),
      );
      expect(response.status).toBe(mode === "client" ? 401 : 403);
      const denial = await response.text();
      expect(denial).not.toContain(clientToken);
      expect(denial).not.toContain(gatewayToken);
    } finally {
      await app.dispose();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("rejects a client-supplied workspace root that is not registered", async () => {
    const { app, authHeaders, send, stateDir } = await makeApp(mode);
    try {
      const response = await send(
        new Request("http://upstream.invalid/api/transfers/browser-upload/begin", {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            ...beginBody,
            destination: { ...beginBody.destination, workspaceRoot: "/srv/spoofed" },
          }),
        }),
      );
      expect(response.status).toBe(409);
      const body = await response.text();
      expect(body).not.toContain(clientToken);
      expect(body).not.toContain(gatewayToken);
    } finally {
      await app.dispose();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("begins and streams a validated file part without leaking credentials", async () => {
    const { app, authHeaders, send, stateDir } = await makeApp(mode);
    try {
      const beginResponse = await send(
        new Request("http://upstream.invalid/api/transfers/browser-upload/begin", {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify(beginBody),
        }),
      );
      expect(beginResponse.status).toBe(200);
      const beginResult = (await beginResponse.json()) as { transferId: string };
      expect(beginResult.transferId).toMatch(/^[a-f0-9]{32}$/);
      expect(JSON.stringify(beginResult)).not.toContain(clientToken);
      expect(JSON.stringify(beginResult)).not.toContain(gatewayToken);

      const partResponse = await send(
        new Request("http://upstream.invalid/api/transfers/browser-upload/part", {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/json" },
          body: JSON.stringify({
            transferId: beginResult.transferId,
            entryIndex: 0,
            offset: 0,
            data: Buffer.from("hello").toString("base64"),
          }),
        }),
      );
      expect(partResponse.status).toBe(200);
      const partResult = await partResponse.json();
      expect(partResult).toMatchObject({
        transferId: beginResult.transferId,
        nextOffset: 5,
        complete: true,
        aborted: false,
      });
      expect(JSON.stringify(partResult)).not.toContain(clientToken);
      expect(JSON.stringify(partResult)).not.toContain(gatewayToken);
    } finally {
      await app.dispose();
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});
