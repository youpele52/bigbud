import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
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

/** Typed owner refusals as value-free user text (the web names the host); nothing is replayed. */
export function ownerShellError(cause: unknown): string {
  const host = SSH_HOST_PHRASE;
  if (cause instanceof Error && "code" in cause) {
    switch ((cause as { code?: unknown }).code) {
      case "shellTimedOut":
        return `The command on ${host} timed out and was stopped. It was not run again.`;
      case "shellCancelled":
        return `The command on ${host} was cancelled. It was not run again.`;
      case "outcomeUnknown":
        return `bigbud could not confirm whether the command on ${host} finished. It was not run again; check its result.`;
      case "workspacePathDenied":
        return `This SSH host refused the command's folder: it is missing, the SSH user cannot open it, or it is reached through a symlink.`;
      case "ownerUnavailable":
        // Sent before the owner was lost: the command may have run on the host.
        return isUnsentOwnerError(cause)
          ? `bigbud's SSH connection service is not running, so the command was not started on ${host}.`
          : `bigbud's SSH connection service stopped while the command was running on ${host}. It was not run again; check its result before retrying.`;
      case "sessionQuota":
        return `Too many commands are running on ${host}. This one was not started.`;
    }
  }
  return cause instanceof Error ? cause.message : `The command could not be run on ${host}.`;
}
