export type DirectSshTransferErrorCode =
  | "DIRECT_SSH_TOO_LARGE"
  | "DIRECT_SSH_INTEGRITY"
  | "DIRECT_SSH_SOURCE_CHANGED"
  | "DIRECT_SSH_NEST_RACE"
  | "DIRECT_SSH_HOST_TOOLS"
  | "DIRECT_SSH_OWNER"
  | "DIRECT_SSH_OUTCOME_UNKNOWN";

export class DirectSshTransferError extends Error {
  constructor(
    readonly code: DirectSshTransferErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DirectSshTransferError";
  }
}

export const DIRECT_SSH_MAX_FILE_BYTES = 256 * 1024 * 1024;
export const DIRECT_SSH_STAGE_PREFIX = ".bigbud-xfer-";

export function assertDirectSshFileSize(path: string, size: number): void {
  if (!Number.isSafeInteger(size) || size < 0 || size > DIRECT_SSH_MAX_FILE_BYTES) {
    throw new DirectSshTransferError(
      "DIRECT_SSH_TOO_LARGE",
      `${path} exceeds 256 MiB. Install the bigbud agent to transfer larger files.`,
    );
  }
}

export function isDirectSshInternalName(name: string): boolean {
  return name.startsWith(DIRECT_SSH_STAGE_PREFIX) || name.startsWith(".xfer-root-");
}
