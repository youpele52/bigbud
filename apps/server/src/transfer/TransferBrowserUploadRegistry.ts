import { Effect, Layer, ServiceMap } from "effect";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { TRANSFER_BROWSER_UPLOAD_MAX_BYTES } from "@bigbud/contracts/transfer/transfer.limits.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { ServerConfig } from "../startup/config.ts";
import { TransferManager } from "./TransferManager.ts";
import {
  BrowserUploadError,
  cancelBrowserUpload,
  sweepBrowserUploads,
  BROWSER_UPLOAD_SESSION_TTL_MS,
  type RetainedBrowserUpload,
  type BrowserUploadSession,
} from "./browserUpload.ts";
import { executionRowToResolvedSpec } from "./transferResolvedSpec.recovery.ts";
import type { ResolvedTransferSpec } from "./transferResolvedSpec.ts";
import type { TransferManagerShape } from "./TransferManager.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";

import { readBrowserUploadSession } from "./browserUpload.session.ts";

const terminal = new Set(["done", "doneWithWarnings", "failed", "cancelled", "expired"]);
const OWNER_MARKER = ".bigbud-browser-upload-owner";
const MAX_SESSIONS = 2;

export interface BrowserUploadRuntime {
  readonly session: BrowserUploadSession;
  readonly transferId: string;
  readonly filename: string;
  readonly size: number;
  readonly spec: ResolvedTransferSpec;
  readonly sourcePath: string;
  readonly destinationRoot: string;
  state: "receiving" | "ready" | "starting" | "running";
  readonly expiresAt?: number;
  readonly binding?: import("./browserUpload.manifest.ts").BrowserUploadBinding;
  receivedBytes: number;
  startingPromise?: Promise<void> | undefined;
}

export interface BrowserUploadRegistryShape {
  readonly uploads: Map<string, BrowserUploadRuntime>;
  readonly retained: Map<string, RetainedBrowserUpload>;
  readonly opening: Set<string>;
  available: boolean;
  startingCount: number;
  startingBytes: number;
  readonly reserveBegin: (size: number) => () => void;
}

export class BrowserUploadSessionRegistry extends ServiceMap.Service<
  BrowserUploadSessionRegistry,
  BrowserUploadRegistryShape
>()("bigbud/transfer/BrowserUploadSessionRegistry") {}

export async function cancelUnfinishedBrowserUpload(
  uploads: BrowserUploadRegistryShape["uploads"],
  transferId: string,
): Promise<boolean> {
  const upload = uploads.get(transferId);
  if (!upload) return false;
  if (upload.state === "starting" && upload.startingPromise) await upload.startingPromise;
  if (uploads.get(transferId) !== upload) return true;
  if (upload.state === "running") return false;
  await cancelBrowserUpload(upload.session);
  uploads.delete(transferId);
  return true;
}

export function makeBrowserUploadRegistryState(available: boolean): BrowserUploadRegistryShape {
  const uploads = new Map<string, BrowserUploadRuntime>();
  const state = {
    uploads,
    retained: new Map<string, RetainedBrowserUpload>(),
    opening: new Set<string>(),
    available,
    startingCount: 0,
    startingBytes: 0,
    reserveBegin(size: number) {
      const activeBytes = [...uploads.values(), ...state.retained.values()].reduce(
        (total, upload) => total + upload.size,
        0,
      );
      if (
        uploads.size + state.retained.size + state.startingCount >= MAX_SESSIONS ||
        activeBytes + state.startingBytes + size > TRANSFER_BROWSER_UPLOAD_MAX_BYTES
      ) {
        throw new BrowserUploadError("SizeLimit");
      }
      state.startingCount += 1;
      state.startingBytes += size;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        state.startingCount -= 1;
        state.startingBytes -= size;
      };
    },
  } satisfies BrowserUploadRegistryShape;
  return state;
}

export const makeBrowserUploadSessionRegistryTestLayer = () =>
  Layer.succeed(BrowserUploadSessionRegistry, makeBrowserUploadRegistryState(true));

export async function expireBrowserUploads(registry: BrowserUploadRegistryShape, now = Date.now()) {
  for (const [id, upload] of registry.retained) {
    if (now - upload.createdAt < BROWSER_UPLOAD_SESSION_TTL_MS || registry.opening.has(id))
      continue;
    await cancelBrowserUpload(upload.session);
    registry.retained.delete(id);
  }
  for (const [id, upload] of registry.uploads) {
    if (
      !upload.expiresAt ||
      now < upload.expiresAt ||
      registry.opening.has(id) ||
      upload.state !== "receiving"
    )
      continue;
    await cancelUnfinishedBrowserUpload(registry.uploads, id);
  }
}

export const BrowserUploadSessionRegistryLive = Layer.effect(
  BrowserUploadSessionRegistry,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const manager = yield* TransferManager;
    const state = makeBrowserUploadRegistryState(false);
    const initialization = yield* Effect.tryPromise({
      try: () =>
        sweepBrowserUploads(config.stateDir, Date.now(), (upload) =>
          state.retained.set(upload.session.transferId, upload),
        ),
      catch: () => new BrowserUploadError("UnsafePath"),
    }).pipe(Effect.result);
    if (initialization._tag === "Success") {
      state.available = true;
      yield* recoverBrowserUploads(config.stateDir, manager, state.uploads);
    }
    const stop = yield* manager.subscribeAll((snapshot) => {
      if (!terminal.has(snapshot.state)) return;
      const upload = state.uploads.get(snapshot.transferId);
      if (upload?.state === "running" || upload?.state === "starting") {
        state.uploads.delete(snapshot.transferId);
        void cancelBrowserUpload(upload.session).catch(() => undefined);
      }
    });
    yield* Effect.addFinalizer(() => Effect.sync(stop));
    return state;
  }),
);

function recoverBrowserUploads(
  stateDir: string,
  manager: TransferManagerShape,
  uploads: Map<string, BrowserUploadRuntime>,
) {
  return Effect.gen(function* () {
    const snapshots = yield* manager.list();
    const canonicalStateDir = yield* Effect.tryPromise({
      try: () => realpath(stateDir),
      catch: () => new BrowserUploadError("UnsafePath"),
    });
    const stagingRoot = join(canonicalStateDir, "browser-upload-staging");
    for (const snapshot of snapshots) {
      const publication = yield* manager.publication(snapshot.transferId);
      if (publication?.execution.kind !== "browserUpload") continue;
      const restored = yield* Effect.tryPromise({
        try: () => restoreUpload(stateDir, stagingRoot, snapshot, publication.execution),
        catch: () => new BrowserUploadError("UnsafePath"),
      }).pipe(Effect.result);
      if (restored._tag !== "Success" || !restored.success) continue;
      if (terminal.has(snapshot.state)) {
        yield* Effect.tryPromise({
          try: () => cancelBrowserUpload(restored.success!.session),
          catch: () => new BrowserUploadError("UnsafePath"),
        }).pipe(Effect.ignore);
      } else {
        uploads.set(snapshot.transferId, restored.success);
      }
    }
  });
}

async function restoreUpload(
  stateDir: string,
  stagingRoot: string,
  snapshot: TransferSnapshot,
  execution: TransferExecutionRow,
): Promise<BrowserUploadRuntime | undefined> {
  const spec = executionRowToResolvedSpec(execution);
  const sourcePath = execution.sourcePaths[0];
  if (!spec || !sourcePath || !resolve(sourcePath).startsWith(`${stagingRoot}${sep}`))
    return undefined;
  const sessionDir = dirname(sourcePath);
  if (basename(sessionDir) !== snapshot.transferId || (await realpath(sessionDir)) !== sessionDir)
    return undefined;
  const markerPath = join(sessionDir, OWNER_MARKER);
  const marker = await lstat(markerPath).catch(() => undefined);
  if (!marker?.isFile() || marker.isSymbolicLink()) return undefined;
  const owner = await readFile(markerPath, "utf8");
  const sourceInfo = await lstat(sourcePath).catch(() => undefined);
  if (!sourceInfo?.isFile() || sourceInfo.isSymbolicLink()) return undefined;
  const session: BrowserUploadSession = {
    stateDir,
    sessionDir,
    transferId: snapshot.transferId,
    owner,
  };
  const metadata = await readBrowserUploadSession(session);
  return {
    session,
    ...(metadata.binding ? { binding: metadata.binding } : {}),
    transferId: snapshot.transferId,
    filename: basename(sourcePath),
    size: sourceInfo.size,
    spec,
    sourcePath,
    destinationRoot: spec.destination.kind === "workspace" ? spec.destination.workspaceRoot : "",
    state: "running",
    receivedBytes: sourceInfo.size,
  };
}
