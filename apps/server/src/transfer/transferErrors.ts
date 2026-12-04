import type { TransferError as TransferErrorContract } from "@bigbud/contracts/transfer/transfer.schema.ts";

export type TransferErrorCode =
  | "INSUFFICIENT_SPACE"
  | "TRANSFER_LIMIT"
  | "INTEGRITY_MISMATCH"
  | "SOURCE_CHANGED"
  | "INVALID_PATH"
  | "DIRECT_SSH_TOO_LARGE"
  | "AGENT_UNAVAILABLE"
  | "OUTCOME_UNKNOWN"
  | "REMOTE_TO_REMOTE"
  | "ALREADY_EXISTS"
  | "UNSUPPORTED";

export interface TransferErrorContext {
  readonly workspace: string;
  readonly file?: string;
  readonly needed?: string;
}

const messages: Record<TransferErrorCode, (context: TransferErrorContext) => string> = {
  INSUFFICIENT_SPACE: ({ workspace, needed }) =>
    `${workspace} doesn't have enough free space for this transfer (${needed ?? "unknown space"} needed). Nothing was copied.`,
  TRANSFER_LIMIT: () =>
    "This transfer exceeds 100,000 items or 1 TiB. Split it into smaller transfers.",
  INTEGRITY_MISMATCH: ({ file }) =>
    `${file ?? "The file"} arrived damaged twice and was not saved. Try again.`,
  SOURCE_CHANGED: ({ file }) =>
    `${file ?? "The file"} changed while it was being copied and was skipped. Copy it again when it is finished changing.`,
  INVALID_PATH: ({ file }) =>
    `${file ?? "This item"} has a name or location that can't be copied safely and was skipped.`,
  DIRECT_SSH_TOO_LARGE: ({ file, workspace }) =>
    `${file ?? "The file"} is larger than 256 MiB. Install the bigbud agent on ${workspace} to copy files of any size.`,
  AGENT_UNAVAILABLE: ({ workspace }) =>
    `Update the bigbud agent on ${workspace} to copy folders and large files.`,
  OUTCOME_UNKNOWN: ({ workspace }) =>
    `bigbud lost the connection while finishing the transfer to ${workspace}. It will check what was saved when it reconnects.`,
  REMOTE_TO_REMOTE: () =>
    "Copying between two remote workspaces isn't supported yet. Download it first, then upload.",
  ALREADY_EXISTS: ({ file }) =>
    `${file ?? "The file"} couldn't be saved: 100 names were already taken.`,
  UNSUPPORTED: () => "This transfer route is not supported for the selected workspaces.",
};

export function transferError(
  code: TransferErrorCode,
  context: TransferErrorContext,
  retryable = false,
): TransferErrorContract {
  return { code, message: messages[code](context), retryable };
}
