/**
 * The part of Effect RPC's handler options bigbud reads: the calling connection. Effect 4.2
 * passes `{ client }` (a `ServerClient`) where earlier versions passed `{ clientId }`.
 */
export interface WsRpcCallOptions {
  readonly client: { readonly id: number };
}
