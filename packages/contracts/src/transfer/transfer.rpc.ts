import { Schema } from "effect";
import * as Rpc from "effect/unstable/rpc/Rpc";
import { TransferPeerAuthority } from "./rpc.transferAuthority";
import { FinderDropReceipt } from "./finderDrop.schema";
import { BrowserUploadPeerAuthority } from "./rpc.browserUploadAuthority";

import { WS_METHODS } from "../constants/websocket.constant";
import {
  TRANSFER_BROWSER_UPLOAD_MAX_BYTES,
  TRANSFER_MAX_ENTRIES,
  TRANSFER_UPLOAD_PART_BYTES,
} from "./transfer.limits";
import {
  TransferPublishedGrant,
  TransferEndpoint,
  TransferGrant,
  TransferId,
  TransferPlacement,
  TransferSnapshot,
} from "./transfer.schema";

export const TransferControlInput = Schema.Struct({
  transferId: Schema.Union([TransferId, Schema.Literal("all")]),
});
export type TransferControlInput = typeof TransferControlInput.Type;

export const TransferStartInput = Schema.Struct({
  sources: Schema.Array(TransferEndpoint).check(Schema.isMaxLength(TRANSFER_MAX_ENTRIES)),
  destination: TransferEndpoint,
  placement: TransferPlacement,
  sourceGrants: Schema.Array(TransferGrant).check(Schema.isMaxLength(TRANSFER_MAX_ENTRIES)),
  destinationGrant: Schema.optional(TransferGrant),
});
export type TransferStartInput = typeof TransferStartInput.Type;

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
export const BrowserUploadManifest = Schema.Struct({
  key: Sha256Hex,
  chunks: Schema.Array(Sha256Hex).check(
    Schema.isMaxLength(Math.ceil(TRANSFER_BROWSER_UPLOAD_MAX_BYTES / TRANSFER_UPLOAD_PART_BYTES)),
  ),
});
export const BrowserUploadBeginResult = Schema.Union([
  TransferId,
  Schema.Struct({
    transferId: TransferId,
    nextOffset: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: TRANSFER_BROWSER_UPLOAD_MAX_BYTES }),
    ),
    handedOff: Schema.Boolean,
  }),
]);
export type BrowserUploadBeginResult = typeof BrowserUploadBeginResult.Type;
export const BrowserUploadBeginInput = Schema.Struct({
  resume: Schema.optional(BrowserUploadManifest),
  filename: Schema.String.check(
    Schema.isPattern(/^[^/\\\\\\0]+$/),
    Schema.isMinLength(1),
    Schema.isMaxLength(255),
  ),
  size: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(TRANSFER_BROWSER_UPLOAD_MAX_BYTES),
  ),
  destination: Schema.Struct({
    executionTargetId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
    workspaceRoot: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
    relativePath: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  }),
  placement: TransferPlacement,
});
export type BrowserUploadBeginInput = typeof BrowserUploadBeginInput.Type;

const TransferUploadChunkInput = Schema.Struct({
  transferId: TransferId,
  resumeKey: Schema.optional(Sha256Hex),
  entryIndex: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThan(100_000),
  ),
  offset: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
  data: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/),
    Schema.isMinLength(4),
    Schema.isMaxLength(Math.ceil(TRANSFER_UPLOAD_PART_BYTES / 3) * 4),
    Schema.makeFilter((value) => value.length % 4 === 0 || "invalid base64 chunk length"),
    Schema.makeFilter((value) => {
      const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
      return (
        (value.length / 4) * 3 - padding <= TRANSFER_UPLOAD_PART_BYTES ||
        "decoded upload chunk exceeds the byte limit"
      );
    }),
  ),
});
export const TransferUploadPartInput = Schema.Union([
  TransferUploadChunkInput,
  Schema.Struct({
    transferId: TransferId,
    abort: Schema.Literal(true),
    resumeKey: Schema.optional(Sha256Hex),
  }),
]);
export const TransferUploadPartResult = Schema.Struct({
  transferId: TransferId,
  nextOffset: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(TRANSFER_BROWSER_UPLOAD_MAX_BYTES),
  ),
  complete: Schema.Boolean,
  aborted: Schema.Boolean,
});
export type TransferUploadPartResult = typeof TransferUploadPartResult.Type;
export type TransferUploadPartInput = typeof TransferUploadPartInput.Type;

export const TransferRemoveFilesInput = Schema.Struct({
  targetId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  grant: TransferGrant,
});
export type TransferRemoveFilesInput = typeof TransferRemoveFilesInput.Type;

export const WsTransfersStartRpc = Rpc.make(WS_METHODS.transfersStart, {
  payload: TransferStartInput,
  success: TransferId,
}).middleware(TransferPeerAuthority);
export const WsTransfersPauseRpc = Rpc.make(WS_METHODS.transfersPause, {
  payload: TransferControlInput,
  success: Schema.Void,
}).middleware(BrowserUploadPeerAuthority);
export const WsTransfersResumeRpc = Rpc.make(WS_METHODS.transfersResume, {
  payload: TransferControlInput,
  success: Schema.Void,
}).middleware(BrowserUploadPeerAuthority);
export const WsTransfersCancelRpc = Rpc.make(WS_METHODS.transfersCancel, {
  payload: TransferControlInput,
  success: Schema.Void,
}).middleware(BrowserUploadPeerAuthority);
export const WsTransfersListRpc = Rpc.make(WS_METHODS.transfersList, {
  payload: Schema.Struct({}),
  success: Schema.Array(TransferSnapshot),
}).middleware(BrowserUploadPeerAuthority);
export const WsTransfersSubscribeRpc = Rpc.make(WS_METHODS.transfersSubscribe, {
  payload: Schema.Struct({}),
  success: TransferSnapshot,
  stream: true,
}).middleware(BrowserUploadPeerAuthority);
export const WsTransfersBeginBrowserUploadRpc = Rpc.make(WS_METHODS.transfersBeginBrowserUpload, {
  payload: BrowserUploadBeginInput,
  success: BrowserUploadBeginResult,
}).middleware(BrowserUploadPeerAuthority);
export const WsTransfersUploadPartRpc = Rpc.make(WS_METHODS.transfersUploadPart, {
  payload: TransferUploadPartInput,
  success: TransferUploadPartResult,
}).middleware(BrowserUploadPeerAuthority);
export const WsTransfersRemoveFilesRpc = Rpc.make(WS_METHODS.transfersRemoveTransferFiles, {
  payload: TransferRemoveFilesInput,
  success: Schema.Void,
}).middleware(TransferPeerAuthority);
export const WsTransfersGetPublishedGrantRpc = Rpc.make(WS_METHODS.transfersGetPublishedGrant, {
  payload: Schema.Struct({
    transferId: TransferId,
    destinationPath: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  }),
  success: TransferPublishedGrant,
}).middleware(TransferPeerAuthority);

export const WsTransfersRecordFinderDeliveryRpc = Rpc.make(
  WS_METHODS.transfersRecordFinderDelivery,
  {
    payload: Schema.Struct({ receipt: FinderDropReceipt }),
    success: TransferSnapshot,
  },
).middleware(TransferPeerAuthority);

export const WsTransfersClearHistoryRpc = Rpc.make(WS_METHODS.transfersClearHistory, {
  payload: Schema.Struct({}),
  success: Schema.Array(TransferId),
}).middleware(TransferPeerAuthority);
