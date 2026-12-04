import { createHash, randomBytes } from "node:crypto";
import { Effect, Layer, Schema } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TRANSFER_UPLOAD_PART_BYTES } from "@bigbud/contracts/transfer/transfer.limits.ts";
import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import { TransferUploadPartInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";
import { ServerConfig } from "../startup/config.ts";
import { TransferManager } from "../transfer/TransferManager.ts";
import {
  BrowserUploadSessionRegistry,
  makeBrowserUploadRegistryState,
  type BrowserUploadRegistryShape,
} from "../transfer/TransferBrowserUploadRegistry.ts";
import { sweepBrowserUploads } from "../transfer/browserUpload.ts";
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
  registry: BrowserUploadRegistryShape = makeBrowserUploadRegistryState(true),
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
    Layer.succeed(BrowserUploadSessionRegistry, registry),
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

  it("resumes the same manifest-bound upload after registry restart", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "browser-upload-restart-"));
    try {
      const key = randomBytes(32).toString("hex");
      const firstChunk = Buffer.alloc(TRANSFER_UPLOAD_PART_BYTES, 0x41);
      const finalChunk = Buffer.from("z");
      const bytes = Buffer.concat([firstChunk, finalChunk]);
      const resume = {
        key,
        chunks: [firstChunk, finalChunk].map((chunk) =>
          createHash("sha256").update(chunk).digest("hex"),
        ),
      };
      const input = { ...beginInput("report.bin", bytes.length), resume };
      const firstDeps = makeLayer(stateDir);
      const firstHandlers = await handlersFor(firstDeps);
      const begin = firstHandlers[WS_METHODS.transfersBeginBrowserUpload] as (
        input: unknown,
      ) => Effect.Effect<{ transferId: string; nextOffset: number; handedOff: boolean }>;
      const part = firstHandlers[WS_METHODS.transfersUploadPart] as (
        input: unknown,
      ) => Effect.Effect<unknown>;
      const started = await Effect.runPromise(begin(input));
      expect(
        Schema.decodeUnknownSync(TransferUploadPartInput)({
          transferId: started.transferId,
          resumeKey: key,
          entryIndex: 0,
          offset: 0,
          data: firstChunk.toString("base64"),
        }),
      ).toMatchObject({ transferId: started.transferId, resumeKey: key });
      await expect(
        Effect.runPromise(
          part({
            transferId: started.transferId,
            resumeKey: key,
            entryIndex: 0,
            offset: 0,
            data: firstChunk.toString("base64"),
          }),
        ),
      ).resolves.toMatchObject({ nextOffset: firstChunk.length, complete: false });

      const recoveredRegistry = makeBrowserUploadRegistryState(true);
      await sweepBrowserUploads(stateDir, Date.now(), (upload) =>
        recoveredRegistry.retained.set(upload.session.transferId, upload),
      );
      const secondDeps = makeLayer(
        stateDir,
        vi.fn((spec: ResolvedTransferSpec) =>
          Effect.succeed({ transferId: spec.transferId } as never),
        ),
        recoveredRegistry,
      );
      const secondHandlers = await handlersFor(secondDeps);
      const resumeBegin = secondHandlers[WS_METHODS.transfersBeginBrowserUpload] as (
        input: unknown,
      ) => Effect.Effect<{ transferId: string; nextOffset: number; handedOff: boolean }>;
      const resumePart = secondHandlers[WS_METHODS.transfersUploadPart] as (
        input: unknown,
      ) => Effect.Effect<unknown>;
      const resumed = await Effect.runPromise(resumeBegin(input));
      expect(resumed).toEqual({
        transferId: started.transferId,
        nextOffset: firstChunk.length,
        handedOff: false,
      });
      await expect(
        Effect.runPromise(
          resumePart({
            transferId: resumed.transferId,
            resumeKey: key,
            entryIndex: 0,
            offset: firstChunk.length,
            data: finalChunk.toString("base64"),
          }),
        ),
      ).resolves.toMatchObject({ complete: true, aborted: false });
      expect(secondDeps.startResolved).toHaveBeenCalledOnce();
      expect(secondDeps.startResolved.mock.calls[0]?.[0].transferId).toBe(started.transferId);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("requires the resume key for writes and aborts", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "browser-upload-key-"));
    try {
      const deps = makeLayer(stateDir);
      const handlers = await handlersFor(deps);
      const key = randomBytes(32).toString("hex");
      const bytes = Buffer.from("x");
      const begin = handlers[WS_METHODS.transfersBeginBrowserUpload] as (
        input: unknown,
      ) => Effect.Effect<{ transferId: string }>;
      const part = handlers[WS_METHODS.transfersUploadPart] as (
        input: unknown,
      ) => Effect.Effect<unknown>;
      const { transferId } = await Effect.runPromise(
        begin({
          ...beginInput("keyed.txt", bytes.length),
          resume: {
            key,
            chunks: [createHash("sha256").update(bytes).digest("hex")],
          },
        }),
      );
      const chunk = {
        transferId,
        entryIndex: 0,
        offset: 0,
        data: bytes.toString("base64"),
      };
      const wrongKey = "0".repeat(64);
      await expect(Effect.runPromise(part(chunk))).rejects.toThrow();
      await expect(Effect.runPromise(part({ ...chunk, resumeKey: wrongKey }))).rejects.toThrow();
      await expect(Effect.runPromise(part({ transferId, abort: true }))).rejects.toThrow();
      await expect(
        Effect.runPromise(part({ transferId, abort: true, resumeKey: wrongKey })),
      ).rejects.toThrow();
      expect(deps.manager.cancel).not.toHaveBeenCalled();
      expect(deps.startResolved).not.toHaveBeenCalled();
      await expect(Effect.runPromise(part({ ...chunk, resumeKey: key }))).resolves.toMatchObject({
        complete: true,
        aborted: false,
      });
      expect(deps.startResolved).toHaveBeenCalledOnce();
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
