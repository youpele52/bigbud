import { isUnsentOwnerError } from "./sshOwnerPickerProof.client.session.queue.ts";

export const THREAD_SHELL_DEFAULT_TIMEOUT_MS = 30_000;
export const THREAD_SHELL_MAX_TIMEOUT_MS = 120_000;
export const THREAD_SHELL_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export function truncateShellOutput(output: string): {
  readonly output: string;
  readonly truncated: boolean;
} {
  const bytes = Buffer.from(output, "utf8");
  if (bytes.byteLength <= THREAD_SHELL_MAX_OUTPUT_BYTES) return { output, truncated: false };
  return {
    output: bytes.subarray(0, THREAD_SHELL_MAX_OUTPUT_BYTES).toString("utf8"),
    truncated: true,
  };
}

/** Default 30 s, ceiling 120 s; the owner applies the same bound. */
export function boundedTimeout(timeoutMs: number | null | undefined): number {
  if (timeoutMs === null || timeoutMs === undefined || timeoutMs <= 0) {
    return THREAD_SHELL_DEFAULT_TIMEOUT_MS;
  }
  return Math.max(1, Math.min(Math.floor(timeoutMs), THREAD_SHELL_MAX_TIMEOUT_MS));
}

/** Typed owner refusals as user-facing text; nothing is replayed. */
export function ownerShellError(cause: unknown): string {
  if (cause instanceof Error && "code" in cause) {
    switch ((cause as { code?: unknown }).code) {
      case "shellTimedOut":
        return "The remote shell command timed out. The owner lease was terminated and the command was not replayed.";
      case "shellCancelled":
        return "The remote shell command was cancelled for this thread. It was not replayed.";
      case "outcomeUnknown":
        return "The remote shell outcome is unknown. The command was not replayed.";
      case "workspacePathDenied":
        return "The remote shell workspace or cwd was refused by the owner.";
      case "ownerUnavailable":
        // Sent before the owner was lost: the command may have run on the host.
        return isUnsentOwnerError(cause)
          ? "The SSH owner is unavailable. No legacy shell was started."
          : "The SSH connection service stopped while this command was running. It was not run again; check its result before retrying.";
      case "sessionQuota":
        return "Too many remote shell commands are running on this SSH target. No command was started.";
    }
  }
  return cause instanceof Error ? cause.message : "Failed to run shell command over the SSH owner.";
}
