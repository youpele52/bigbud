import { KeybindingsConfigError } from "./keybindings";
import { WsServerUpsertKeybindingRpc } from "./rpc.core";
import { ServerEditableKeybindings, ServerEditKeybindingsInput } from "./server.keybindings";
import { WS_METHODS } from "../constants/websocket.constant";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as Schema from "effect/Schema";

export const WsServerGetEditableKeybindingsRpc = Rpc.make(WS_METHODS.serverGetEditableKeybindings, {
  payload: Schema.Struct({}),
  success: ServerEditableKeybindings,
  error: KeybindingsConfigError,
});

export const WsServerEditKeybindingsRpc = Rpc.make(WS_METHODS.serverEditKeybindings, {
  payload: ServerEditKeybindingsInput,
  success: ServerEditableKeybindings,
  error: KeybindingsConfigError,
});

export const WsKeybindingsRpcs = [
  WsServerUpsertKeybindingRpc,
  WsServerGetEditableKeybindingsRpc,
  WsServerEditKeybindingsRpc,
] as const;
