import { isAbsolute, relative, sep } from "node:path";
import type { ResolvedTransferSpec } from "../transferResolvedSpec.ts";

export function localUploadReadFailure(
  spec: ResolvedTransferSpec,
  error: unknown,
): string | undefined {
  if (spec.kind !== "directSsh" || spec.direction !== "upload" || !(error instanceof Error)) return;
  const { code, path, syscall } = error as NodeJS.ErrnoException;
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    !syscall ||
    !["lstat", "stat", "open", "read", "scandir"].includes(syscall)
  )
    return;
  const owned = spec.sources.some(
    (source) =>
      source.kind === "local" &&
      source.paths.some((root) => {
        const child = relative(root, path);
        return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
      }),
  );
  if (!owned) return;
  if (code === "ENOENT" || code === "ENOTDIR")
    return "A dropped file or folder is no longer at its original location. Drop it again to retry.";
  if (code === "EACCES" || code === "EPERM")
    return "bigbud cannot read the dropped file or folder on this computer. Check file access and drop it again.";
}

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
