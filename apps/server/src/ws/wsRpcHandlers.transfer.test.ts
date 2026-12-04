import { Effect, Layer, Stream } from "effect";
import { createHmac } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import { ServerConfig } from "../startup/config.ts";
import { TransferManager } from "../transfer/TransferManager.ts";
import { makeBrowserUploadSessionRegistryTestLayer } from "../transfer/TransferBrowserUploadRegistry.ts";
import { RemoteAgentTransferProxy } from "../remote-agent/remoteAgentTransferProxy.ts";
import { WorkspaceEntriesError } from "../workspace/Services/WorkspaceEntries.ts";
import { makeWsRpcTransferHandlers } from "./wsRpcHandlers.transfer.ts";

const grantKey = "ab".repeat(32);
const config = {
  mode: "desktop",
  transferGrantKey: grantKey,
} as never;
const unsubscribeAll = vi.fn();
const snapshots = [
  {
    transferId: "cd".repeat(16),
    state: "queued" as const,
    bytesDone: 0,
    bytesTotal: 0,
    filesDone: 0,
    filesTotal: 0,
    savedByDelta: 0,
    warnings: [],
    published: [],
  },
  {
    transferId: "cd".repeat(16),
    state: "running" as const,
    bytesDone: 4,
    bytesTotal: 8,
    filesDone: 0,
    filesTotal: 1,
    savedByDelta: 0,
    warnings: [],
    published: [],
  },
];
const manager = {
  startResolved: vi.fn(() => Effect.succeed({ transferId: "cd".repeat(16) })),
  publication: vi.fn(),
  removeHostFiles: vi.fn(() => Effect.void),
  subscribeAll: vi.fn((listener: (snapshot: (typeof snapshots)[number]) => void) =>
    Effect.sync(() => {
      listener(snapshots[0]!);
      listener(snapshots[1]!);
      return unsubscribeAll;
    }),
  ),
  pause: vi.fn(() => Effect.void),
  pauseAll: vi.fn(() => Effect.void),
  resume: vi.fn(() => Effect.void),
  resumeAll: vi.fn(() => Effect.void),
  cancel: vi.fn(() => Effect.void),
  cancelAll: vi.fn(() => Effect.void),
  list: vi.fn(() => Effect.succeed([])),
};

const baseContext = (projectRoot: string) => ({
  projectionProjectRepository: {
    listAll: () =>
      Effect.succeed([
        {
          workspaceExecutionTargetId: "ssh:host=box",
          workspaceRoot: projectRoot,
          deletedAt: null,
          deletingAt: null,
        },
      ]),
  } as never,
  workspaceRuntime: {
    files: {
      listDirectory: () =>
        Effect.succeed({ entries: [{ path: "src", kind: "directory" as const }] }),
    },
  } as never,
});

const remoteProxy = { openDedicated: vi.fn() } as never;
const serviceLayer = Layer.mergeAll(
  Layer.succeed(ServerConfig, config),
  makeBrowserUploadSessionRegistryTestLayer(),
  Layer.succeed(TransferManager, manager as never),
  Layer.succeed(RemoteAgentTransferProxy, remoteProxy),
);
const lp = (value: string) => {
  const bytes = Buffer.from(value, "utf8");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size, bytes]);
};
const removalGrant = (targetId: string) => {
  const expiryUnixMs = Date.now() + 30_000;
  const nonce128 = "ef".repeat(16);
  const fields = [
    "bigbud-transfer-grant-v1",
    "removeHostFiles",
    "none",
    "",
    targetId,
    String(expiryUnixMs),
    nonce128,
  ];
  return {
    operation: "removeHostFiles",
    direction: "none",
    canonicalLocalPath: "",
    targetId,
    expiryUnixMs,
    nonce128,
    mac: createHmac("sha256", Buffer.from(grantKey, "hex"))
      .update(Buffer.concat(fields.map(lp)))
      .digest("hex"),
  };
};

describe("transfer RPC handlers", () => {
  it("rejects missing or forged source grants before touching local paths", async () => {
    const localPathResolver = {
      source: vi.fn(async (path: string) => path),
      destination: vi.fn(async (path: string) => path),
    };
    const handlers = await Effect.runPromise(
      Effect.provide(
        makeWsRpcTransferHandlers(baseContext("/srv/project"), localPathResolver),
        serviceLayer,
      ),
    );
    const start = handlers[WS_METHODS.transfersStart] as (input: unknown) => Effect.Effect<unknown>;
    const source = { kind: "local", path: "/not-opened-before-grant" };
    const destination = {
      kind: "workspace",
      executionTargetId: "ssh:host=box",
      workspaceRoot: "/srv/project",
      relativePath: "dest",
    };
    await expect(
      Effect.runPromise(
        start({ sources: [source], destination, placement: "tree", sourceGrants: [] }),
      ),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(
        start({
          sources: [source],
          destination,
          placement: "tree",
          sourceGrants: [
            {
              operation: "upload",
              direction: "upload",
              canonicalLocalPath: source.path,
              targetId: "ssh:host=box",
              expiryUnixMs: Date.now() + 30_000,
              nonce128: "12".repeat(16),
              mac: "00".repeat(32),
            },
          ],
        }),
      ),
    ).rejects.toThrow();
    expect(localPathResolver.source).not.toHaveBeenCalled();
    expect(manager.startResolved).not.toHaveBeenCalled();
  });

  it("requires a one-use removal grant and removes only indexed stages for its target", async () => {
    const handlers = await Effect.runPromise(
      Effect.provide(makeWsRpcTransferHandlers(baseContext("/srv/project")), serviceLayer),
    );
    const remove = handlers[WS_METHODS.transfersRemoveTransferFiles] as (
      input: unknown,
    ) => Effect.Effect<unknown>;
    const grant = removalGrant("target-a");
    await Effect.runPromise(remove({ targetId: "target-a", grant }));
    expect(manager.removeHostFiles).toHaveBeenCalledExactlyOnceWith("target-a");
    await expect(Effect.runPromise(remove({ targetId: "target-a", grant }))).rejects.toThrow();
    expect(manager.removeHostFiles).toHaveBeenCalledOnce();
  });

  it("issues a published grant only for the exact journaled local output", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "bigbud-published-handler-"));
    try {
      const destinationRoot = join(temporary, "Downloads");
      await mkdir(destinationRoot);
      const destinationPath = join(destinationRoot, "saved.txt");
      await writeFile(destinationPath, "saved");
      const canonicalRoot = await realpath(destinationRoot);
      const canonicalPath = await realpath(destinationPath);
      manager.publication.mockReturnValueOnce(
        Effect.succeed({
          snapshot: {
            ...snapshots[1]!,
            state: "done" as const,
            published: [
              { sourcePath: "source.txt", destinationPath: canonicalPath, renamed: false },
            ],
          },
          execution: {
            transferId: "cd".repeat(16),
            direction: "download",
            kind: "agent",
            state: "done",
            sourceTargetId: "ssh:host=box",
            sourceRoot: "/srv/project",
            sourcePaths: ["source.txt"],
            destinationTargetId: null,
            destinationRoot: dirname(canonicalRoot),
            destinationRelative: basename(canonicalRoot),
            placement: "tree",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
        }),
      );
      const handlers = await Effect.runPromise(
        Effect.provide(makeWsRpcTransferHandlers(baseContext("/srv/project")), serviceLayer),
      );
      const issue = handlers[WS_METHODS.transfersGetPublishedGrant] as (
        input: unknown,
      ) => Effect.Effect<any>;
      const grant = await Effect.runPromise(
        issue({ transferId: "cd".repeat(16), destinationPath: canonicalPath }),
      );
      expect(grant).toMatchObject({
        transferId: "cd".repeat(16),
        canonicalLocalPath: canonicalPath,
        destinationRoot: canonicalRoot,
      });
      expect(grant.mac).toMatch(/^[0-9a-f]{64}$/);
      await expect(
        Effect.runPromise(
          issue({ transferId: "cd".repeat(16), destinationPath: join(canonicalRoot, "forged") }),
        ),
      ).rejects.toThrow();
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("streams the initial state and live updates, then unsubscribes on close", async () => {
    const handlers = await Effect.runPromise(
      Effect.provide(makeWsRpcTransferHandlers(baseContext("/srv/project")), serviceLayer),
    );
    const subscribe = handlers[WS_METHODS.transfersSubscribe] as () => Stream.Stream<unknown>;
    const events = await Effect.runPromise(subscribe().pipe(Stream.take(2), Stream.runCollect));
    expect(Array.from(events)).toEqual(snapshots);
    expect(manager.subscribeAll).toHaveBeenCalledOnce();
    expect(unsubscribeAll).toHaveBeenCalledOnce();
  });

  it("rejects a spoofed workspace root before dispatching or consuming grants", async () => {
    const handlers = await Effect.runPromise(
      Effect.provide(makeWsRpcTransferHandlers(baseContext("/srv/project")), serviceLayer),
    );
    const start = handlers[WS_METHODS.transfersStart] as (input: unknown) => Effect.Effect<unknown>;
    await expect(
      Effect.runPromise(
        start({
          sources: [
            {
              kind: "workspace",
              executionTargetId: "ssh:host=box",
              workspaceRoot: "/etc",
              relativePath: "passwd",
            },
          ],
          destination: { kind: "local", path: "/tmp/received" },
          placement: "tree",
          sourceGrants: [],
          destinationGrant: {},
        }),
      ),
    ).rejects.toThrow();
    expect(manager.startResolved).not.toHaveBeenCalled();
  });

  it("refuses a local destination that is not an existing directory", async () => {
    const handlers = await Effect.runPromise(
      Effect.provide(makeWsRpcTransferHandlers(baseContext("/srv/project")), serviceLayer),
    );
    const start = handlers[WS_METHODS.transfersStart] as (input: unknown) => Effect.Effect<unknown>;
    await expect(
      Effect.runPromise(
        start({
          sources: [
            {
              kind: "workspace",
              executionTargetId: "ssh:host=box",
              workspaceRoot: "/srv/project",
              relativePath: "src",
            },
          ],
          destination: { kind: "local", path: process.execPath },
          placement: "tree",
          sourceGrants: [],
          destinationGrant: {},
        }),
      ),
    ).rejects.toThrow();
    expect(manager.startResolved).not.toHaveBeenCalled();
  });

  it("fails closed when project lookup cannot query workspace runtime", async () => {
    const context = {
      ...baseContext("/srv/project"),
      workspaceRuntime: {
        files: {
          listDirectory: () =>
            Effect.fail(
              new WorkspaceEntriesError({
                cwd: "/srv/project",
                operation: "list",
                detail: "unavailable",
              }),
            ),
        },
      } as never,
    };
    const handlers = await Effect.runPromise(
      Effect.provide(makeWsRpcTransferHandlers(context), serviceLayer),
    );
    const start = handlers[WS_METHODS.transfersStart] as (input: unknown) => Effect.Effect<unknown>;
    await expect(
      Effect.runPromise(
        start({
          sources: [
            {
              kind: "workspace",
              executionTargetId: "ssh:host=box",
              workspaceRoot: "/srv/project",
              relativePath: "src",
            },
          ],
          destination: { kind: "local", path: "/tmp/received" },
          placement: "tree",
          sourceGrants: [],
          destinationGrant: {},
        }),
      ),
    ).rejects.toThrow();
    expect(manager.startResolved).not.toHaveBeenCalled();
  });
});
