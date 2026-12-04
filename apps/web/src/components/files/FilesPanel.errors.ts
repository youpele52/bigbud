import { presentSshErrorMessage } from "../remote/SshSignIn.logic";
import { describeSshTargetNow } from "../remote/SshTargetLine.target";

/**
 * A server error as the Files panel shows it. SSH server messages are value-free and say "this
 * SSH host"; for an SSH workspace the host's display name is restored here, and unreachable
 * or host-key failures get the shared SSH wording. Other targets keep the text unchanged.
 */
export function presentFilesErrorMessage(
  message: string,
  executionTargetId: string | null | undefined,
): string {
  if (!executionTargetId?.startsWith("ssh:")) return message;
  return presentSshErrorMessage(
    message,
    describeSshTargetNow(executionTargetId),
    executionTargetId,
  );
}

export function isConfirmedMissingWorkspacePathError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /\b(?:ENOENT|ENOTDIR)\b|no such file or directory/i.test(message) ||
    /\bNOT_FOUND:\s*workspace path was not found\b/i.test(message)
  );
}
