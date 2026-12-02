import {
  WsTransfersStartRpc,
  WsTransfersPauseRpc,
  WsTransfersResumeRpc,
  WsTransfersCancelRpc,
  WsTransfersListRpc,
  WsTransfersSubscribeRpc,
  WsTransfersBeginBrowserUploadRpc,
  WsTransfersUploadPartRpc,
  WsTransfersRemoveFilesRpc,
  WsTransfersGetPublishedGrantRpc,
} from "./transfer.rpc";

export const WsTransferRpcs = [
  WsTransfersStartRpc,
  WsTransfersPauseRpc,
  WsTransfersResumeRpc,
  WsTransfersCancelRpc,
  WsTransfersListRpc,
  WsTransfersSubscribeRpc,
  WsTransfersBeginBrowserUploadRpc,
  WsTransfersUploadPartRpc,
  WsTransfersRemoveFilesRpc,
  WsTransfersGetPublishedGrantRpc,
] as const;
