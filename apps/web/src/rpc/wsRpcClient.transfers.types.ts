import type {
  BrowserUploadBeginInput,
  BrowserUploadBeginResult,
  TransferStartInput,
  TransferUploadPartInput,
  TransferUploadPartResult,
} from "@bigbud/contracts/transfer/transfer.rpc.ts";
import type {
  TransferId,
  TransferPublishedGrant,
  TransferSnapshot,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferRemoveFilesInput } from "@bigbud/contracts/transfer/transfer.rpc.ts";

import type { StreamSubscriptionOptions } from "./wsRpcClient.types";

export interface WsTransferRpcMethods {
  readonly start: (input: TransferStartInput) => Promise<TransferId>;
  readonly pause: (transferId: TransferId | "all") => Promise<void>;
  readonly resume: (transferId: TransferId | "all") => Promise<void>;
  readonly cancel: (transferId: TransferId | "all") => Promise<void>;
  readonly list: () => Promise<ReadonlyArray<TransferSnapshot>>;
  readonly subscribe: (
    listener: (snapshot: TransferSnapshot) => void,
    options?: StreamSubscriptionOptions,
  ) => () => void;
  readonly getPublishedGrant: (input: {
    readonly transferId: TransferId;
    readonly destinationPath: string;
  }) => Promise<TransferPublishedGrant>;
  readonly removeTransferFiles: (input: TransferRemoveFilesInput) => Promise<void>;
  readonly beginBrowserUpload: (
    input: BrowserUploadBeginInput,
  ) => Promise<BrowserUploadBeginResult>;
  readonly uploadBrowserPart: (
    input: TransferUploadPartInput,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<TransferUploadPartResult>;
}
