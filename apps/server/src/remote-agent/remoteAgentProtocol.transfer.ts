export const REMOTE_AGENT_TRANSFER_CAPABILITY = "transfer.delta";
export const EXACT_TREE_CLEANUP_CAPABILITY = "transfer.exact-tree-cleanup";
export const LOCKED_TREE_RECEIVER = 3;
export const REMOVE_EXISTING_TREE_STAGE = 4;
export const REMOTE_AGENT_TRANSFER_FRAME = {
  openRequest: 150,
  openResponse: 151,
  manifest: 152,
  fileRequest: 153,
  signature: 154,
  delta: 155,
  fileResult: 156,
  credit: 157,
  statusRequest: 158,
  statusResponse: 159,
  controlRequest: 160,
  controlResponse: 161,
  sweepRequest: 162,
  sweepResponse: 163,
} as const;

export interface TransferLimits {
  readonly maxEntries: number;
  readonly maxTotalBytes: number;
  readonly creditBytes: number;
}
export interface TransferResumeSummary {
  readonly manifestDigest: Uint8Array;
  readonly filesPublished: number;
  readonly filesStaged: number;
  readonly verifiedBytes: number;
}
export interface TransferEntry {
  readonly index: number;
  readonly relativePath: Uint8Array;
  readonly kind: number;
  readonly size: number;
  readonly mode: number;
  readonly mtimeNs: bigint;
  readonly linkTarget: Uint8Array;
  readonly skip: number;
}
export interface TransferOpCopy {
  readonly block: number;
  readonly count: number;
}
export type TransferOp =
  | { readonly kind: "copy"; readonly copy: TransferOpCopy }
  | { readonly kind: "literal"; readonly literal: Uint8Array };

export type RemoteAgentTransferFrame =
  | {
      readonly type: "transferOpenRequest";
      readonly value: {
        readonly requestId: string;
        readonly transferId: Uint8Array;
        readonly role: number;
        readonly workspaceHandle: string;
        readonly destination: Uint8Array;
        readonly sources: ReadonlyArray<Uint8Array>;
        readonly placement: number;
        readonly resume: boolean;
        readonly limits?: TransferLimits;
      };
    }
  | {
      readonly type: "transferOpenResponse";
      readonly value: {
        readonly requestId: string;
        readonly transferId: Uint8Array;
        readonly errorCode: string;
        readonly errorMessage: string;
        readonly resume?: TransferResumeSummary;
        readonly stagingRoot: Uint8Array;
      };
    }
  | {
      readonly type: "transferManifest";
      readonly value: {
        readonly transferId: Uint8Array;
        readonly seq: number;
        readonly entries: ReadonlyArray<TransferEntry>;
        readonly last: boolean;
        readonly manifestDigest: Uint8Array;
      };
    }
  | {
      readonly type: "transferFileRequest";
      readonly value: {
        readonly transferId: Uint8Array;
        readonly index: number;
        readonly basis: number;
        readonly signatureBlocks: number;
        readonly blockSize: number;
        readonly resumeFrom: number;
      };
    }
  | {
      readonly type: "transferSignature";
      readonly value: {
        readonly transferId: Uint8Array;
        readonly index: number;
        readonly seq: number;
        readonly weak: ReadonlyArray<number>;
        readonly strong: Uint8Array;
        readonly last: boolean;
      };
    }
  | {
      readonly type: "transferDelta";
      readonly value: {
        readonly transferId: Uint8Array;
        readonly index: number;
        readonly seq: number;
        readonly ops: ReadonlyArray<TransferOp>;
        readonly last: boolean;
        readonly fileSha256: Uint8Array;
        readonly sourceChanged: boolean;
      };
    }
  | {
      readonly type: "transferFileResult";
      readonly value: {
        readonly transferId: Uint8Array;
        readonly index: number;
        readonly state: number;
        readonly errorCode: string;
        readonly literalBytes: number;
        readonly matchedBytes: number;
      };
    }
  | {
      readonly type: "transferCredit";
      readonly value: { readonly transferId: Uint8Array; readonly bytes: number };
    }
  | {
      readonly type: "transferStatusRequest";
      readonly value: { readonly requestId: string; readonly transferId: Uint8Array };
    }
  | {
      readonly type: "transferStatusResponse";
      readonly value: {
        readonly requestId: string;
        readonly transferId: Uint8Array;
        readonly state: number;
        readonly resume?: TransferResumeSummary;
        readonly errorCode: string;
        readonly errorMessage: string;
      };
    }
  | {
      readonly type: "transferControlRequest";
      readonly value: {
        readonly requestId: string;
        readonly transferId: Uint8Array;
        readonly action: number;
      };
    }
  | {
      readonly type: "transferControlResponse";
      readonly value: {
        readonly requestId: string;
        readonly transferId: Uint8Array;
        readonly state: number;
        readonly published: ReadonlyArray<{
          readonly index: number;
          readonly relativePath: Uint8Array;
          readonly renamed: boolean;
        }>;
        readonly errorCode: string;
        readonly errorMessage: string;
      };
    }
  | {
      readonly type: "transferSweepRequest";
      readonly value: {
        readonly olderThanSeconds: number;
        readonly keep: ReadonlyArray<Uint8Array>;
      };
    }
  | {
      readonly type: "transferSweepResponse";
      readonly value: {
        readonly removedStages: number;
        readonly removedBytes: number;
        readonly errorCode: string;
      };
    };
