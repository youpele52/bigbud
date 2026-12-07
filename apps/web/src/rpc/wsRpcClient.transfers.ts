import { WS_METHODS } from "@bigbud/contracts";
import type { WsTransferRpcMethods } from "./wsRpcClient.transfers.types";
import type { WsTransport } from "./wsTransport";

const EMPTY = {};
export function createTransferRpcMethods(transport: WsTransport): WsTransferRpcMethods {
  return {
    start: (input) => transport.request((client) => client[WS_METHODS.transfersStart](input)),
    pause: (transferId) =>
      transport.request((client) => client[WS_METHODS.transfersPause]({ transferId })),
    resume: (transferId) =>
      transport.request((client) => client[WS_METHODS.transfersResume]({ transferId })),
    cancel: (transferId) =>
      transport.request((client) => client[WS_METHODS.transfersCancel]({ transferId })),
    clearHistory: () =>
      transport.request((client) => client[WS_METHODS.transfersClearHistory](EMPTY)),
    list: () => transport.request((client) => client[WS_METHODS.transfersList](EMPTY)),
    subscribe: (listener, options) =>
      transport.subscribe(
        (client) => client[WS_METHODS.transfersSubscribe](EMPTY),
        listener,
        options,
      ),
    getPublishedGrant: (input) =>
      transport.request((client) => client[WS_METHODS.transfersGetPublishedGrant](input)),
    recordFinderDelivery: (receipt) =>
      transport.request((client) => client[WS_METHODS.transfersRecordFinderDelivery]({ receipt }), {
        signal: AbortSignal.timeout(10_000),
      }),
    removeTransferFiles: (input) =>
      transport.request((client) => client[WS_METHODS.transfersRemoveTransferFiles](input)),
    beginBrowserUpload: (input) =>
      transport.request((client) => client[WS_METHODS.transfersBeginBrowserUpload](input)),
    uploadBrowserPart: (input, options) =>
      transport.request((client) => client[WS_METHODS.transfersUploadPart](input), options),
  };
}
