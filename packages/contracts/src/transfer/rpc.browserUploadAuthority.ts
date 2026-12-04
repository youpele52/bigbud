import * as RpcMiddleware from "effect/unstable/rpc/RpcMiddleware";
import { Schema } from "effect";

export class BrowserUploadAuthorizationError extends Schema.TaggedErrorClass<BrowserUploadAuthorizationError>()(
  "BrowserUploadAuthorizationError",
  { code: Schema.Literal("unauthorized"), message: Schema.String },
) {}

/** Allows only the bounded browser-upload data plane, never general transfer controls. */
export class BrowserUploadPeerAuthority extends RpcMiddleware.Service<BrowserUploadPeerAuthority>()(
  "bigbud/server/BrowserUploadPeerAuthority",
  { error: BrowserUploadAuthorizationError },
) {}
