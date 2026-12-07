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
  WsTransfersRecordFinderDeliveryRpc,
  WsTransfersClearHistoryRpc,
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
  WsTransfersRecordFinderDeliveryRpc,
  WsTransfersClearHistoryRpc,
] as const;
