import type { SshKeyboardInteractivePrompt } from "@bigbud/contracts/server/server.sshKeyboardInteractive";

import {
  formatSshSignInTitle,
  formatSshWrongAttempt,
  isSshPasswordPrompt,
  presentSshErrorMessage,
  SSH_PASSWORD_PROMPT_LINE,
  SSH_TOO_MANY_ATTEMPTS_MESSAGE,
  type SshSignInSecretKind,
} from "./SshSignIn.logic";
import type { SshTargetDescriptor } from "./SshTargetLine.logic";

export interface SshKeyboardInteractiveView {
  readonly title: string;
  /** The line under the target (the password variant's explanation), if any. */
  readonly description: string | null;
  readonly fieldLabel: string | null;
  readonly submitLabel: "Continue" | "Sign in";
  readonly error: string | null;
}

/**
 * How one keyboard-interactive step reads. A plain password prompt is the Password variant; any
 * other prompt is labelled with the server's own text. Steps and `Continue` appear only once a
 * refused login showed how many prompts there are; attempts only after a wrong answer.
 */
export function presentSshKeyboardInteractiveStep(input: {
  readonly target: SshTargetDescriptor | null;
  readonly executionTargetId: string | null;
  readonly prompt: SshKeyboardInteractivePrompt | null;
  readonly knownSteps: number | null;
  readonly refusedKind: SshSignInSecretKind;
  readonly failureReason: string | undefined;
  readonly error: string | null;
}): SshKeyboardInteractiveView {
  const { target, prompt, knownSteps } = input;
  const isPassword = prompt !== null && isSshPasswordPrompt(prompt.prompt);
  const error =
    input.failureReason === "exhausted"
      ? SSH_TOO_MANY_ATTEMPTS_MESSAGE
      : input.failureReason === "rejected"
        ? formatSshWrongAttempt(input.refusedKind, prompt?.attemptsRemaining)
        : input.error === null
          ? null
          : presentSshErrorMessage(input.error, target, input.executionTargetId);
  return {
    title: formatSshSignInTitle(
      target,
      prompt ? { current: prompt.round, total: knownSteps } : null,
    ),
    description: isPassword ? SSH_PASSWORD_PROMPT_LINE : null,
    fieldLabel: prompt === null ? null : isPassword ? "Password" : prompt.prompt.trim(),
    submitLabel:
      prompt !== null && knownSteps !== null && prompt.round < knownSteps ? "Continue" : "Sign in",
    error,
  };
}
