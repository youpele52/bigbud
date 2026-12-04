import { Effect } from "effect";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import {
  BrowserUploadError,
  cancelBrowserUpload,
  type BrowserUploadSession,
} from "../transfer/browserUpload.ts";
import type { TransferManagerShape } from "../transfer/TransferManager.ts";
import type { TransferExecutionRow } from "../transfer/transferJournal.ts";
import { executionRowToResolvedSpec } from "../transfer/transferResolvedSpec.recovery.ts";
import type { BrowserUploadRuntime } from "../transfer/TransferBrowserUploadRegistry.ts";
import type { BrowserUploadRegistryShape } from "../transfer/TransferBrowserUploadRegistry.ts";
import { TransferGrantError } from "../transfer/transferGrantAuthority.ts";

const terminal = new Set(["done", "doneWithWarnings", "failed", "cancelled", "expired"]);
const OWNER_MARKER = ".bigbud-browser-upload-owner";

export const recoverBrowserUploadSessions = (
  stateDir: string,
  manager: TransferManagerShape,
  active: BrowserUploadRegistryShape["uploads"],
) =>
  Effect.gen(function* () {
    const snapshots = yield* Effect.orDie(manager.list());
    const canonicalStateDir = yield* Effect.tryPromise({
      try: () => realpath(stateDir),
      catch: () => new TransferGrantError("Browser upload staging root is unavailable."),
    }).pipe(Effect.orDie);
    const stagingRoot = join(canonicalStateDir, "browser-upload-staging");
    for (const snapshot of snapshots) {
      const publication = yield* Effect.orDie(manager.publication(snapshot.transferId));
      if (publication?.execution.kind !== "browserUpload") continue;
      const restored = yield* Effect.tryPromise({
        try: () => restoreUpload(stateDir, stagingRoot, snapshot, publication.execution),
        catch: () => new TransferGrantError("Could not recover browser upload session."),
      }).pipe(Effect.result);
      if (restored._tag === "Success" && restored.success) {
        if (terminal.has(snapshot.state)) {
          yield* Effect.tryPromise({
            try: () => cancelBrowserUpload(restored.success!.session),
            catch: () => new BrowserUploadError("UnsafePath"),
          }).pipe(Effect.ignore);
        } else {
          active.set(snapshot.transferId, restored.success);
        }
      }
    }
  });

async function restoreUpload(
  stateDir: string,
  stagingRoot: string,
  snapshot: TransferSnapshot,
  execution: TransferExecutionRow,
): Promise<BrowserUploadRuntime | undefined> {
  const spec = executionRowToResolvedSpec(execution);
  const sourcePath = execution.sourcePaths[0];
  if (!spec || !sourcePath || !isAbsolute(sourcePath)) return undefined;
  const stagedRelative = relative(stagingRoot, resolve(sourcePath));
  if (
    stagedRelative === "" ||
    stagedRelative === ".." ||
    stagedRelative.startsWith(`..${sep}`) ||
    isAbsolute(stagedRelative)
  )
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
  return {
    session,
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
