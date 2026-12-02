import { Effect, Option, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import { basename, posix } from "node:path";

import { ServerConfig } from "../startup/config.ts";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { WorkspaceRuntime } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { resolveRegisteredWorkspacePath } from "../transfer/transferResolve.workspace.ts";
import { authorizeWebsocketRpcConnection } from "./wsConnectionAuthorization.ts";
import { parseByteRangeHeader } from "./http.fileResponse.ts";

const CHUNK_BYTES = 256 * 1024;
const MAX_RANGE_BYTES = 64 * 1024 * 1024;

export function makeWorkspaceDownloadChunks(input: {
  readonly readRange: (
    offset: number,
    maxBytes: number,
  ) => Effect.Effect<{ bytes: Uint8Array }, unknown>;
  readonly start: number;
  readonly length: number;
}): Stream.Stream<Uint8Array, unknown> {
  if (input.length === 0) return Stream.empty;
  return Stream.range(0, Math.ceil(input.length / CHUNK_BYTES) - 1).pipe(
    Stream.mapEffect((index) =>
      input.readRange(
        input.start + index * CHUNK_BYTES,
        Math.min(CHUNK_BYTES, input.length - index * CHUNK_BYTES),
      ),
    ),
    Stream.map((result) => result.bytes),
  );
}

export function safeFilename(value: string): string {
  return value.replace(/[\r\n"\\]/g, "_").replace(/[^\x20-\x7e]/g, "_") || "download";
}

export function makeWorkspaceFileDownloadRouteLayer(options: {
  readonly authorizeLocalRequest: boolean;
}) {
  return HttpRouter.add(
    "GET",
    "/api/workspace-file-download",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (options.authorizeLocalRequest) {
        const config = yield* Effect.serviceOption(ServerConfig);
        if (Option.isNone(config)) return HttpServerResponse.text("Unauthorized", { status: 401 });
        const auth = authorizeWebsocketRpcConnection({
          mode: config.value.mode,
          authToken: config.value.authToken,
          url: request.url,
          headers: request.headers,
        });
        if (auth !== "authorized") {
          return HttpServerResponse.text("Unauthorized", {
            status: auth === "invalid-url" ? 400 : auth === "incompatible" ? 426 : 401,
          });
        }
      }

      const url = HttpServerRequest.toURL(request);
      if (Option.isNone(url)) return HttpServerResponse.text("Bad Request", { status: 400 });
      const executionTargetId = url.value.searchParams.get("executionTargetId");
      const workspaceRoot = url.value.searchParams.get("workspaceRoot");
      const relativePath = url.value.searchParams.get("relativePath");
      if (
        !executionTargetId ||
        !workspaceRoot ||
        !relativePath ||
        url.value.searchParams.getAll("relativePath").length !== 1
      ) {
        return HttpServerResponse.text("Missing or repeated workspace file parameters", {
          status: 400,
        });
      }

      const projectRepository = yield* Effect.serviceOption(ProjectionProjectRepository);
      if (Option.isNone(projectRepository))
        return HttpServerResponse.text("Workspace unavailable", { status: 404 });
      const runtime = yield* Effect.serviceOption(WorkspaceRuntime);
      if (Option.isNone(runtime))
        return HttpServerResponse.text("Workspace unavailable", { status: 404 });
      const workspaceRuntime = runtime.value;
      const resolved = yield* resolveRegisteredWorkspacePath({
        endpoint: { kind: "workspace", executionTargetId, workspaceRoot, relativePath },
        projects: projectRepository.value,
        runtime: workspaceRuntime,
        purpose: "source",
      }).pipe(Effect.result);
      if (resolved._tag === "Failure")
        return HttpServerResponse.text("Invalid workspace file", { status: 404 });

      const {
        executionTargetId: target,
        workspaceRoot: root,
        relativePath: safePath,
      } = resolved.success;
      const directory = posix.dirname(safePath);
      const listing = yield* workspaceRuntime.files
        .listDirectory({
          executionTargetId: target,
          cwd: root,
          ...(directory === "." ? {} : { relativePath: directory }),
        })
        .pipe(Effect.result);
      if (
        listing._tag === "Failure" ||
        !listing.success.entries.some(
          (entry) =>
            entry.path === posix.basename(safePath) &&
            entry.kind === "file" &&
            entry.nameNotUtf8 !== true,
        )
      ) {
        return HttpServerResponse.text("Workspace file unavailable", { status: 404 });
      }

      const first = yield* workspaceRuntime.files
        .readFileRange({
          executionTargetId: target,
          cwd: root,
          relativePath: safePath,
          offset: 0,
          maxBytes: 0,
        })
        .pipe(Effect.result);
      if (
        first._tag === "Failure" ||
        !Number.isSafeInteger(first.success.sizeBytes) ||
        first.success.sizeBytes < 0
      ) {
        return HttpServerResponse.text("Workspace file unavailable", { status: 404 });
      }
      const range = parseByteRangeHeader(request.headers["range"], first.success.sizeBytes);
      if (range === "unsatisfiable") {
        return HttpServerResponse.text("Range Not Satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${first.success.sizeBytes}` },
        });
      }
      if (range && range.end - range.start + 1 > MAX_RANGE_BYTES) {
        return HttpServerResponse.text("Requested range is too large", {
          status: 416,
          headers: { "Content-Range": `bytes */${first.success.sizeBytes}` },
        });
      }
      const start = range?.start ?? 0;
      const end = range?.end ?? Math.max(0, first.success.sizeBytes - 1);
      const length = first.success.sizeBytes === 0 ? 0 : end - start + 1;
      const chunks = makeWorkspaceDownloadChunks({
        start,
        length,
        readRange: (offset, maxBytes) =>
          workspaceRuntime.files.readFileRange({
            executionTargetId: target,
            cwd: root,
            relativePath: safePath,
            offset,
            maxBytes,
          }),
      });
      const filename = safeFilename(basename(safePath));
      return HttpServerResponse.stream(chunks, {
        status: range ? 206 : 200,
        headers: {
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(basename(safePath))}`,
          "Content-Length": String(length),
          ...(range ? { "Content-Range": `bytes ${start}-${end}/${first.success.sizeBytes}` } : {}),
        },
      });
    }),
  );
}

export const workspaceFileDownloadRouteLayer = makeWorkspaceFileDownloadRouteLayer({
  authorizeLocalRequest: true,
});
