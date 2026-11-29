import {
  describeSshTarget,
  formatSshTargetName,
  formatSshTargetPhrase,
  nameSshHostPhrase,
  replaceSshTargetIds,
  type SshTargetDescriptor,
} from "./SshTargetLine.logic";

/** Footer of every SSH sign-in prompt. */
/** The note as shown in brackets next to the password or passphrase label. */
export const SSH_SIGN_IN_NOTE_SHORT = "used for this connection only, never saved";
export const SSH_PASSWORD_PROMPT_LINE = "The server is asking for your password.";
export const SSH_TOO_MANY_ATTEMPTS_MESSAGE =
  "Too many wrong attempts. Disconnect and reconnect to start a new sign-in.";
export const SSH_HOST_IDENTITY_CHANGED_MESSAGE =
  "The server's identity changed since you last connected.";

export type SshSignInSecretKind = "passphrase" | "password" | "answer";

const WRONG_SECRET: Record<SshSignInSecretKind, string> = {
  passphrase: "Wrong passphrase.",
  password: "Wrong password.",
  answer: "Incorrect answer.",
};

/** `Wrong password. 2 attempts left.`; without a known count, only the first sentence. */
export function formatSshWrongAttempt(
  kind: SshSignInSecretKind,
  attemptsRemaining?: number | null,
): string {
  const wrong = WRONG_SECRET[kind];
  if (attemptsRemaining === undefined || attemptsRemaining === null || attemptsRemaining <= 0)
    return wrong;
  return `${wrong} ${attemptsRemaining} ${attemptsRemaining === 1 ? "attempt" : "attempts"} left.`;
}

/** OpenSSH's own password prompts: `user@host's password:`, `Password:`, `(user@host) Password:`. */
export function isSshPasswordPrompt(prompt: string): boolean {
  return /^(?:\([^)]*\)\s*)?(?:\S+'s\s+)?password:?$/iu.test(prompt.trim());
}

/** `Sign in to dev-1`, with ` · Step 2 of 3` (or ` · Step 2`) once more than one step is seen. */
export function formatSshSignInTitle(
  target: SshTargetDescriptor | null,
  step?: { readonly current: number; readonly total: number | null } | null,
): string {
  const title = `Sign in to ${target ? formatSshTargetName(target) : "the server"}`;
  if (!step) return title;
  const { current, total } = step;
  if (total !== null && total > 1) return `${title} · Step ${current} of ${total}`;
  return current > 1 ? `${title} · Step ${current}` : title;
}

/** `Trust dev-1?` for a host-key decision. */
export function formatSshTrustTitle(target: SshTargetDescriptor | null): string {
  return `Trust ${target ? formatSshTargetName(target) : "this server"}?`;
}

/** OpenSSH's and the SSH owner's texts for a host that cannot be reached at all. */
const UNREACHABLE =
  /ssh: connect to host \S+ port \d+: (?:Connection refused|Connection timed out|Operation timed out|No route to host|Network is unreachable|Host is down)|ssh: Could not resolve hostname|Connection timed out during banner exchange|The SSH connection failed\. Check that the configured host and port are reachable\.|Can't reach (?:the jump host for )?this SSH host\. Check your VPN or network connection/iu;
const UNREACHABLE_JUMP = /^Can't reach the jump host for this SSH host\./u;
const HOST_KEY_CHANGED =
  /The SSH host key changed(?:\. The SSH owner refused the connection\.|, so bigbud refused to connect\.)|REMOTE HOST IDENTIFICATION HAS CHANGED/u;

export function isSshUnreachableMessage(message: string): boolean {
  return UNREACHABLE.test(message);
}

/**
 * A server error as an SSH prompt or toast shows it: unreachable and changed-identity failures
 * get plain wording, refused secrets read "Wrong …", and internal target ids become the target's
 * name. `target` is the prompt's own target (with its resolved alias), when known.
 */
export function presentSshErrorMessage(
  message: string,
  target: SshTargetDescriptor | null,
  executionTargetId?: string | null,
): string {
  const trimmed = message.trim();
  if (UNREACHABLE_JUMP.test(trimmed))
    return `Can't reach the jump host for ${target ? formatSshTargetPhrase(target) : "the server"}. Check your VPN or network connection, then retry.`;
  if (isSshUnreachableMessage(trimmed))
    return `Can't reach ${target ? formatSshTargetPhrase(target) : "the server"}. Check your VPN or network connection, then retry.`;
  if (HOST_KEY_CHANGED.test(trimmed)) return SSH_HOST_IDENTITY_CHANGED_MESSAGE;
  if (trimmed === "Incorrect passphrase for this SSH key.")
    return formatSshWrongAttempt("passphrase");
  if (/^Incorrect password for .+\.$/u.test(trimmed)) return formatSshWrongAttempt("password");
  const own = target ?? (executionTargetId ? describeSshTarget(executionTargetId) : null);
  return nameSshHostPhrase(
    replaceSshTargetIds(trimmed, (id) => {
      const described = id === executionTargetId && target ? target : describeSshTarget(id);
      return described ? formatSshTargetPhrase(described) : null;
    }),
    own ? formatSshTargetPhrase(own) : null,
  );
}
