import type * as RpcGroup from "effect/rpc/RpcGroup";
import { WS_METHODS } from "../constants/websocket.constant";
import { WsRpcGroupCore } from "./rpc.group.core";
import { WsRpcGroupRest } from "./rpc.group.rest";
import { WorkspaceAccessRpcs } from "./rpc.workspaceAccess";

export { WS_METHODS };
export * from "./rpc.reexports";
export { WsServerRetryTextGenerationRpc } from "./rpc.textGeneration";

// Two halves plus an explicit annotation keep the declaration emitter from expanding the
// whole group into one inferred type, which exceeds its serialization limit (TS7056).
export const WsRpcGroup: RpcGroup.RpcGroup<
  | RpcGroup.Rpcs<typeof WsRpcGroupCore>
  | RpcGroup.Rpcs<typeof WsRpcGroupRest>
  | (typeof WorkspaceAccessRpcs)[number]
> = WsRpcGroupCore.merge(WsRpcGroupRest).add(...WorkspaceAccessRpcs);
