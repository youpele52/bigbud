import * as RpcMiddleware from "effect/unstable/rpc/RpcMiddleware";
import { Schema } from "effect";

export class TransferAuthorizationError extends Schema.TaggedErrorClass<TransferAuthorizationError>()(
  "TransferAuthorizationError",
  { code: Schema.Literal("unauthorized"), message: Schema.String },
) {}

/** Per-request authority proving the connection arrived over the local desktop /ws route. */
export class TransferPeerAuthority extends RpcMiddleware.Service<TransferPeerAuthority>()(
  "bigbud/server/TransferPeerAuthority",
  { error: TransferAuthorizationError },
) {}
