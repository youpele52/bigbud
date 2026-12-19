/**
 * Request ids for bigbud's own RPC clients.
 *
 * Effect 4.2 numbers request ids by default, but backends still on Effect 4.0.0-beta.43 (older
 * remote backends and hosts during a version skew) reject a numeric id with an "Invalid request
 * id" defect and always echo ids back as strings. Decimal strings work with both: older servers
 * parse them, and Effect 4.2 servers echo them unchanged.
 *
 * The counter is shared by every client in the process, as Effect's default is, so clients that
 * share one connection never reuse an id.
 *
 * @module rpcRequestIds
 */
import * as RpcMessage from "effect/rpc/RpcMessage";

let nextRequestId = 0;

/** Returns the next process-unique request id as a decimal string. */
export const nextRpcRequestId = (): RpcMessage.RequestId =>
  RpcMessage.RequestId(String(nextRequestId++));
