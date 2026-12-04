import { Effect, Layer, Option, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import * as Schema from "effect/Schema";

import { WS_METHODS } from "@bigbud/contracts/constants/websocket.constant.ts";
import {
  BrowserUploadBeginInput,
  TransferUploadPartInput,
  type BrowserUploadBeginInput as BrowserUploadBeginInputType,
  type BrowserUploadBeginResult,
  type TransferUploadPartInput as TransferUploadPartInputType,
} from "@bigbud/contracts/transfer/transfer.rpc.ts";
import { TRANSFER_UPLOAD_PART_BYTES } from "@bigbud/contracts/transfer/transfer.limits.ts";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { WorkspaceRuntime } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { TransferManager } from "../transfer/TransferManager.ts";
import { makeBrowserUploadTransferApi } from "./wsRpcHandlers.transfer.browserUpload.ts";

const MAX_JSON_BODY_BYTES = Math.ceil(TRANSFER_UPLOAD_PART_BYTES / 3) * 4 + 16 * 1024;
const MAX_JSON_BODY_CHUNKS = 16_384;

interface JsonBodyChunks {
  readonly parts: Array<Uint8Array>;
  size: number;
  chunkCount: number;
}

export const collectBoundedJsonBodyChunks = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Stream.runFoldEffect(
    stream,
    (): JsonBodyChunks => ({ parts: [], size: 0, chunkCount: 0 }),
    (acc, part) => {
      const size = acc.size + part.byteLength;
      if (size > MAX_JSON_BODY_BYTES || acc.chunkCount >= MAX_JSON_BODY_CHUNKS) {
        return Effect.fail(new UploadRequestError(413));
      }
      acc.parts.push(part);
      acc.size = size;
      acc.chunkCount += 1;
      return Effect.succeed(acc);
    },
  );

class UploadRequestError extends Error {
  constructor(readonly status: 400 | 413) {
    super("Invalid browser upload request.");
  }
}

const readJsonBody = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const contentLength = request.headers["content-length"];
    if (contentLength !== undefined) {
      const declaredSize = Number(contentLength);
      if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
        return yield* Effect.fail(new UploadRequestError(400));
      }
      if (declaredSize > MAX_JSON_BODY_BYTES)
        return yield* Effect.fail(new UploadRequestError(413));
    }
    const body = yield* collectBoundedJsonBodyChunks(request.stream).pipe(
      Effect.mapError((error) =>
        error instanceof UploadRequestError ? error : new UploadRequestError(400),
      ),
    );
    return yield* Effect.try({
      try: () => JSON.parse(Buffer.concat(body.parts, body.size).toString("utf8")) as unknown,
      catch: () => new UploadRequestError(400),
    });
  });

const decodeBody = <A, I>(
  request: HttpServerRequest.HttpServerRequest,
  schema: Schema.Codec<A, I>,
) =>
  readJsonBody(request).pipe(
    Effect.flatMap((body) =>
      Effect.try({
        try: () => Schema.decodeUnknownSync(schema)(body, { onExcessProperty: "error" }),
        catch: () => new UploadRequestError(400),
      }),
    ),
  );

const responseForRequestError = (error: unknown) =>
  HttpServerResponse.text("Invalid browser upload request.", {
    status: error instanceof UploadRequestError ? error.status : 400,
  });

const unavailableRoutes = () =>
  Layer.mergeAll(
    HttpRouter.add(
      "POST",
      "/api/transfers/browser-upload/begin",
      HttpServerResponse.text("Upload unavailable", { status: 503 }),
    ),
    HttpRouter.add(
      "POST",
      "/api/transfers/browser-upload/part",
      HttpServerResponse.text("Upload unavailable", { status: 503 }),
    ),
  );

/** Mount only inside remote-client/mobile routers with their global authentication middleware. */
export const makeBrowserUploadHttpRoutesLayer = () =>
  Layer.unwrap(
    Effect.gen(function* () {
      const runtime = yield* Effect.serviceOption(WorkspaceRuntime);
      const manager = yield* Effect.serviceOption(TransferManager);
      if (Option.isNone(runtime) || Option.isNone(manager)) return unavailableRoutes();
      const projects = yield* Effect.serviceOption(ProjectionProjectRepository);
      const handlers = yield* makeBrowserUploadTransferApi(
        {
          workspaceRuntime: runtime.value,
          projectionProjectRepository: Option.getOrUndefined(projects),
        },
        { allowAuthenticatedRemoteRoute: true },
      ).pipe(Effect.provideService(TransferManager, manager.value));
      const begin = handlers[WS_METHODS.transfersBeginBrowserUpload] as (
        input: BrowserUploadBeginInputType,
      ) => Effect.Effect<BrowserUploadBeginResult, never, never>;
      const part = handlers[WS_METHODS.transfersUploadPart] as (
        input: TransferUploadPartInputType,
      ) => Effect.Effect<unknown, never, never>;

      return Layer.mergeAll(
        HttpRouter.add(
          "POST",
          "/api/transfers/browser-upload/begin",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const decoded = yield* decodeBody(request, BrowserUploadBeginInput).pipe(Effect.result);
            if (decoded._tag === "Failure") return responseForRequestError(decoded.failure);
            return yield* begin(decoded.success).pipe(
              Effect.matchCauseEffect({
                onFailure: () =>
                  Effect.succeed(
                    HttpServerResponse.text("Browser upload was rejected.", { status: 409 }),
                  ),
                onSuccess: (receipt) =>
                  HttpServerResponse.json(
                    typeof receipt === "string" ? { transferId: receipt } : receipt,
                  ),
              }),
            );
          }),
        ),
        HttpRouter.add(
          "POST",
          "/api/transfers/browser-upload/part",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const decoded = yield* decodeBody(request, TransferUploadPartInput).pipe(Effect.result);
            if (decoded._tag === "Failure") return responseForRequestError(decoded.failure);
            return yield* part(decoded.success).pipe(
              Effect.matchCauseEffect({
                onFailure: () =>
                  Effect.succeed(
                    HttpServerResponse.text("Browser upload part was rejected.", { status: 409 }),
                  ),
                onSuccess: (result) => HttpServerResponse.json(result),
              }),
            );
          }),
        ),
      );
    }),
  );
