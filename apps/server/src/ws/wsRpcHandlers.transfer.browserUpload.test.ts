import { Effect, Layer } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import { ServerConfig } from "../startup/config.ts";
import { TransferManager } from "../transfer/TransferManager.ts";
import { makeBrowserUploadSessionRegistryTestLayer } from "../transfer/TransferBrowserUploadRegistry.ts";
import type { ResolvedTransferSpec } from "../transfer/transferResolvedSpec.ts";
import { RemoteAgentTransferProxy } from "../remote-agent/remoteAgentTransferProxy.ts";
import { makeWsRpcBrowserUploadHandlers } from "./wsRpcHandlers.transfer.browserUpload.ts";

const project = {
  projectId: "project-1",
  title: "Project",
  providerRuntimeExecutionTargetId: "ssh:host=box",
  workspaceExecutionTargetId: "ssh:host=box",
  executionTargetId: "ssh:host=box",
  workspaceRoot: "/srv/project",
  workspaceKind: "external" as const,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletingAt: null,
  deletedAt: null,
};
const context = (listDirectory = () => Effect.succeed({ entries: [] as never[] })) => ({
  projectionProjectRepository: { listAll: () => Effect.succeed([project]) } as never,
  workspaceRuntime: { files: { listDirectory } } as never,
});
const makeLayer = (
  stateDir: string,
  startResolved = vi.fn((spec: ResolvedTransferSpec) =>
    Effect.succeed({ transferId: spec.transferId } as never),
  ),
) => {
  const listeners = new Set<(snapshot: { transferId: string; state: string }) => void>();
  const manager = {
    startResolved,
    list: () => Effect.succeed([]),
    publication: () => Effect.succeed(undefined),
    subscribeAll: (listener: (snapshot: { transferId: string; state: string }) => void) =>
      Effect.sync(() => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
    updateProgress: () => Effect.void,
    cancel: vi.fn(() => Effect.void),
  };
  const layer = Layer.mergeAll(
    Layer.succeed(TransferManager, manager as never),
    makeBrowserUploadSessionRegistryTestLayer(),
    Layer.succeed(ServerConfig, { mode: "web", stateDir } as never),
    Layer.succeed(RemoteAgentTransferProxy, { openDedicated: vi.fn() } as never),
  );
  return { layer, manager, startResolved, listeners };
};
const beginInput = (filename: string, size: number) => ({
  filename,
  size,
  destination: {
    executionTargetId: "ssh:host=box",
    workspaceRoot: "/srv/project",
    relativePath: ".",
  },
  placement: "tree",
});

const handlersFor = async (deps: ReturnType<typeof makeLayer>, ctx = context()) =>
  Effect.runPromise(Effect.scoped(Effect.provide(makeWsRpcBrowserUploadHandlers(ctx), deps.layer)));

describe("browser upload RPC handlers", () => {
  it("streams grant-free chunks and starts the same literal-only transfer ID after SHA verification", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "browser-upload-handler-"));
    try {
      const deps = makeLayer(stateDir);
      const handlers = await handlersFor(deps);
      const begin = handlers[WS_METHODS.transfersBeginBrowserUpload] as (
        input: unknown,
      ) => Effect.Effect<string>;
      const part = handlers[WS_METHODS.transfersUploadPart] as (
        input: unknown,
      ) => Effect.Effect<unknown>;
      const transferId = await Effect.runPromise(begin(beginInput("report.pdf", 5)));
      await expect(
        Effect.runPromise(
          part({
            transferId,
            entryIndex: 0,
            offset: 0,
            data: Buffer.from("he").toString("base64"),
          }),
        ),
      ).resolves.toMatchObject({ transferId, nextOffset: 2, complete: false });
      await expect(
        Effect.runPromise(
          part({
            transferId,
            entryIndex: 0,
            offset: 2,
            data: Buffer.from("llo").toString("base64"),
          }),
        ),
      ).resolves.toMatchObject({ transferId, nextOffset: 5, complete: true, aborted: false });
      const spec = deps.startResolved.mock.calls[0]?.[0];
      expect(spec).toMatchObject({ transferId, kind: "browserUpload", literalOnly: true });
      expect(spec?.sources[0]).toMatchObject({ kind: "local" });
      expect(spec?.destination).toMatchObject({
        kind: "workspace",
        executionTargetId: "ssh:host=box",
        workspaceRoot: "/srv/project",
      });
      await expect(
        Effect.runPromise(
          part({
            transferId,
            entryIndex: 0,
            offset: 2,
            data: Buffer.from("llo").toString("base64"),
          }),
        ),
      ).resolves.toMatchObject({ transferId, complete: true });
      expect(deps.startResolved).toHaveBeenCalledOnce();
      for (const listener of deps.listeners) listener({ transferId, state: "done" });
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("starts zero-byte uploads immediately and aborts unfinished sessions", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "browser-upload-empty-"));
    try {
      const deps = makeLayer(stateDir);
      const handlers = await handlersFor(deps);
      const begin = handlers[WS_METHODS.transfersBeginBrowserUpload] as (
        input: unknown,
      ) => Effect.Effect<string>;
      const part = handlers[WS_METHODS.transfersUploadPart] as (
        input: unknown,
      ) => Effect.Effect<unknown>;
      const emptyId = await Effect.runPromise(begin(beginInput("empty.txt", 0)));
      expect(deps.startResolved.mock.calls[0]?.[0]).toMatchObject({
        transferId: emptyId,
        kind: "browserUpload",
        literalOnly: true,
      });
      const unfinishedId = await Effect.runPromise(begin(beginInput("partial.txt", 4)));
      await expect(
        Effect.runPromise(part({ transferId: unfinishedId, abort: true })),
      ).resolves.toMatchObject({ transferId: unfinishedId, aborted: true });
      expect(deps.startResolved).toHaveBeenCalledOnce();
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("serializes abort against an in-flight start and cancels after acceptance", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "browser-upload-start-abort-"));
    try {
      let release!: () => void;
      const startGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const startResolved = vi.fn((spec: ResolvedTransferSpec) =>
        Effect.promise(async () => {
          await startGate;
          return { transferId: spec.transferId } as never;
        }),
      );
      const deps = makeLayer(stateDir, startResolved);
      const handlers = await handlersFor(deps);
      const begin = handlers[WS_METHODS.transfersBeginBrowserUpload] as (
        input: unknown,
      ) => Effect.Effect<string>;
      const part = handlers[WS_METHODS.transfersUploadPart] as (
        input: unknown,
      ) => Effect.Effect<unknown>;
      const transferId = await Effect.runPromise(begin(beginInput("racing.txt", 1)));
      const finalPart = Effect.runPromise(
        part({
          transferId,
          entryIndex: 0,
          offset: 0,
          data: Buffer.from("x").toString("base64"),
        }),
      );
      await vi.waitFor(() => expect(startResolved).toHaveBeenCalledOnce());
      const abort = Effect.runPromise(part({ transferId, abort: true }));
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(deps.manager.cancel).not.toHaveBeenCalled();
      release();
      await Promise.all([finalPart, abort]);
      expect(deps.manager.cancel).toHaveBeenCalledOnce();
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("reserves in-flight admissions before asynchronous workspace resolution", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "browser-upload-admission-"));
    try {
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const deps = makeLayer(stateDir);
      const handlers = await handlersFor(
        deps,
        context(() =>
          Effect.promise(async () => {
            await blocked;
            return { entries: [] };
          }),
        ),
      );
      const begin = handlers[WS_METHODS.transfersBeginBrowserUpload] as (
        input: unknown,
      ) => Effect.Effect<string>;
      const first = Effect.runPromise(begin(beginInput("one.txt", 1)));
      const second = Effect.runPromise(begin(beginInput("two.txt", 1)));
      await expect(Effect.runPromise(begin(beginInput("three.txt", 1)))).rejects.toThrow();
      release();
      const ids = await Promise.all([first, second]);
      expect(new Set(ids).size).toBe(2);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});
