import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import type { WorkspaceRuntimeBackendShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { acquireOwnerPreview } from "../ssh/sshOwnerPreviewStream.ts";
import { isDirectSshExecutionTarget } from "../remote-agent/remoteAgentTransport.ts";
import { parseByteRangeHeader } from "./http.fileResponse.ts";
import { workspaceFileChunks } from "./http.workspaceChunks.ts";

export const serveRemoteWorkspaceFile = Effect.fn("http.serveRemoteWorkspaceFile")(
  function* (input: {
    readonly request: HttpServerRequest.HttpServerRequest;
    readonly files: WorkspaceRuntimeBackendShape["files"];
    readonly executionTargetId: string;
    readonly cwd: string;
    readonly relativePath: string;
    readonly contentType: string;
    readonly cacheControl: string;
  }) {
    const read = (offset: number, maxBytes: number) =>
      input.files.readFileRange({
        executionTargetId: input.executionTargetId,
        cwd: input.cwd,
        relativePath: input.relativePath,
        offset,
        maxBytes,
      });
    const opened = yield* (
      isDirectSshExecutionTarget(input.executionTargetId)
        ? acquireOwnerPreview(input)
        : Effect.succeed(undefined)
    ).pipe(Effect.result);
    if (opened._tag === "Failure")
      return HttpServerResponse.text("Unable to open the remote preview stream.", {
        status: 502,
        headers: { "Cache-Control": input.cacheControl },
      });
    const lease = opened.success;
    const probe = yield* (
      lease
        ? Effect.succeed({ sizeBytes: lease.sizeBytes })
        : read(0, 0).pipe(Effect.map(({ sizeBytes }) => ({ sizeBytes })))
    ).pipe(Effect.result);
    if (probe._tag === "Failure") {
      const outsideRoot = probe.failure._tag === "WorkspacePathOutsideRootError";
      return HttpServerResponse.text(
        outsideRoot
          ? "Invalid workspace file path"
          : "Unable to read this remote file. Check the connection and file access.",
        {
          status: outsideRoot ? 400 : 502,
          headers: { "Cache-Control": input.cacheControl },
        },
      );
    }
    const { sizeBytes } = probe.success;
    const range = parseByteRangeHeader(input.request.headers["range"], sizeBytes);
    if (range === "unsatisfiable") {
      return HttpServerResponse.text("Range Not Satisfiable", {
        status: 416,
        headers: { "Content-Range": `bytes */${sizeBytes}` },
      });
    }
    const length = range ? range.end - range.start + 1 : sizeBytes;
    const chunks = lease
      ? lease.span(range?.start ?? 0, length)
      : workspaceFileChunks({
          start: range?.start ?? 0,
          length,
          readRange: (offset, maxBytes) =>
            read(offset, maxBytes).pipe(
              Effect.flatMap((result) =>
                result.sizeBytes === sizeBytes
                  ? Effect.succeed(result)
                  : Effect.fail(new Error("Workspace file size changed during preview.")),
              ),
            ),
        });
    return HttpServerResponse.stream(chunks, {
      status: range ? 206 : 200,
      contentType: input.contentType,
      contentLength: length,
      headers: {
        "Referrer-Policy": "no-referrer",
        "Accept-Ranges": "bytes",
        "Cache-Control": input.cacheControl,
        ...(range ? { "Content-Range": `bytes ${range.start}-${range.end}/${sizeBytes}` } : {}),
      },
    });
  },
);
