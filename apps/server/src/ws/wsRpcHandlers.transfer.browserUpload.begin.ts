import * as Effect from "effect/Effect";
import { link, lstat, stat } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type {
  BrowserUploadBeginInput,
  BrowserUploadBeginResult,
} from "@bigbud/contracts/transfer/transfer.rpc.ts";
import type { TransferManagerShape } from "../transfer/TransferManager.ts";
import {
  beginBrowserUpload,
  cancelBrowserUpload,
  resumeBrowserUpload,
  BROWSER_UPLOAD_SESSION_TTL_MS,
  type BrowserUploadSession,
} from "../transfer/browserUpload.ts";
import { browserUploadIdentity } from "../transfer/browserUpload.manifest.ts";
import {
  expireBrowserUploads,
  type BrowserUploadRuntime,
  type BrowserUploadRegistryShape,
} from "../transfer/TransferBrowserUploadRegistry.ts";
import { TransferGrantError } from "../transfer/transferGrantAuthority.ts";
import { makeResolvedTransferSpec } from "../transfer/transferResolvedSpec.ts";
import type {
  ResolvedWorkspacePath,
  TransferWorkspaceResolveError,
} from "../transfer/transferResolve.workspace.ts";

async function namedSource(session: BrowserUploadSession, filename: string) {
  const source = join(session.sessionDir, "source"),
    named = join(session.sessionDir, filename);
  if (source !== named) {
    try {
      await link(source, named);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      const [sourceInfo, namedInfo] = await Promise.all([stat(source), lstat(named)]);
      if (
        !namedInfo.isFile() ||
        namedInfo.isSymbolicLink() ||
        sourceInfo.dev !== namedInfo.dev ||
        sourceInfo.ino !== namedInfo.ino
      )
        throw new TransferGrantError("Browser upload filename is not owned.");
    }
  }
  return named;
}

export function browserUploadBeginHandler(deps: {
  readonly stateDir: string;
  readonly route: string;
  readonly registry: BrowserUploadRegistryShape;
  readonly available: boolean;
  readonly manager: TransferManagerShape;
  readonly resolve: (
    input: BrowserUploadBeginInput,
  ) => Effect.Effect<ResolvedWorkspacePath, TransferWorkspaceResolveError>;
  readonly start: (upload: BrowserUploadRuntime) => Effect.Effect<string>;
}) {
  const { registry } = deps;
  return (input: BrowserUploadBeginInput): Effect.Effect<BrowserUploadBeginResult> =>
    Effect.orDie(
      Effect.gen(function* () {
        if (!deps.available || !registry.available)
          return yield* Effect.die(new TransferGrantError("Browser uploads are disabled."));
        yield* Effect.promise(() => expireBrowserUploads(registry));
        let release: (() => void) | undefined,
          opening: string | undefined,
          created: BrowserUploadSession | undefined;
        return yield* Effect.gen(function* () {
          if (!input.resume) release = registry.reserveBegin(input.size);
          const destination = yield* deps.resolve(input);
          const identity = browserUploadIdentity(input, destination, deps.route);
          const transferId = identity?.transferId ?? randomBytes(16).toString("hex");
          if (identity) {
            if (registry.opening.has(transferId))
              return yield* Effect.die(
                new TransferGrantError("Browser upload admission is in progress."),
              );
            opening = transferId;
            registry.opening.add(transferId);
            const existing = registry.uploads.get(transferId);
            if (existing?.startingPromise) yield* Effect.promise(() => existing.startingPromise!);
            if (existing?.state === "receiving" || existing?.state === "ready") {
              if (existing.expiresAt === undefined || existing.expiresAt <= Date.now())
                return yield* Effect.die(new TransferGrantError("Browser upload expired."));
              if (existing.state === "ready") yield* deps.start(existing);
              return {
                transferId,
                nextOffset: existing.receivedBytes,
                handedOff: existing.state !== "receiving",
              };
            }
            const publication = yield* deps.manager.publication(transferId);
            if (publication) {
              if (
                publication.execution.kind !== "browserUpload" ||
                Date.parse(publication.execution.expiresAt) <= Date.now() ||
                ["failed", "cancelled", "expired"].includes(publication.snapshot.state)
              )
                return yield* Effect.die(
                  new TransferGrantError(
                    "Previous browser transfer has ended. Check its result before retrying.",
                  ),
                );
              return { transferId, nextOffset: input.size, handedOff: true };
            }
            if (existing?.state === "running")
              return { transferId, nextOffset: input.size, handedOff: true };
          }
          const retained = identity ? registry.retained.get(transferId) : undefined;
          if (identity && !retained) release = registry.reserveBegin(input.size);
          const session =
            retained?.session ??
            (created = yield* Effect.promise(() =>
              beginBrowserUpload(deps.stateDir, {
                transferId,
                owner: randomBytes(32).toString("hex"),
                filename: input.filename,
                size: input.size,
                ...(identity ? { binding: identity.binding } : {}),
              }),
            ));
          const receivedBytes =
            retained && identity
              ? yield* Effect.promise(() =>
                  resumeBrowserUpload(session, identity.binding, input.filename, input.size),
                )
              : 0;
          const sourcePath = yield* Effect.promise(() => namedSource(session, input.filename));
          const upload: BrowserUploadRuntime = {
            session,
            transferId,
            filename: input.filename,
            size: input.size,
            sourcePath,
            destinationRoot: destination.workspaceRoot,
            spec: makeResolvedTransferSpec({
              transferId,
              sources: [{ kind: "local", paths: [sourcePath] }],
              destination: {
                kind: "workspace",
                executionTargetId: destination.executionTargetId,
                workspaceRoot: destination.workspaceRoot,
                relativePaths: [destination.relativePath],
              },
              direction: "upload",
              placement: input.placement,
              kind: "browserUpload",
              literalOnly: true,
            }),
            state: receivedBytes === input.size ? "ready" : "receiving",
            receivedBytes,
            ...(identity
              ? {
                  binding: identity.binding,
                  expiresAt: (retained?.createdAt ?? Date.now()) + BROWSER_UPLOAD_SESSION_TTL_MS,
                }
              : {}),
          };
          registry.uploads.set(transferId, upload);
          registry.retained.delete(transferId);
          created = undefined;
          if (upload.state === "ready") yield* deps.start(upload);
          return identity
            ? { transferId, nextOffset: receivedBytes, handedOff: upload.state === "running" }
            : transferId;
        }).pipe(
          Effect.ensuring(
            Effect.promise(async () => {
              if (created) await cancelBrowserUpload(created).catch(() => undefined);
              if (opening) registry.opening.delete(opening);
              release?.();
            }),
          ),
        );
      }),
    );
}
