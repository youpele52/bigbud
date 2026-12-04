import * as Rpc from "effect/unstable/rpc/Rpc";
import { WS_METHODS } from "../constants/websocket.constant";
import {
  RemoteBackendDetailsInput,
  RemoteBackendDetailsResult,
  RemoteBackendManagementError,
  RemoteBackendStopInput,
  RemoteBackendStopResult,
  WorkspaceModeConvertError,
  WorkspaceModeConvertInput,
  WorkspaceModeConvertResult,
} from "./remoteBackendManagement";

export const WsServerGetRemoteBackendDetailsRpc = Rpc.make(
  WS_METHODS.serverGetRemoteBackendDetails,
  {
    payload: RemoteBackendDetailsInput,
    success: RemoteBackendDetailsResult,
    error: RemoteBackendManagementError,
  },
);
export const WsServerStopRemoteBackendRpc = Rpc.make(WS_METHODS.serverStopRemoteBackend, {
  payload: RemoteBackendStopInput,
  success: RemoteBackendStopResult,
  error: RemoteBackendManagementError,
});
export const WsServerConvertWorkspaceModeRpc = Rpc.make(WS_METHODS.serverConvertWorkspaceMode, {
  payload: WorkspaceModeConvertInput,
  success: WorkspaceModeConvertResult,
  error: WorkspaceModeConvertError,
});
