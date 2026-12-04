import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";
import { Effect } from "effect";
import {
  ServerSshKeyboardInteractiveError,
  type ServerSshKeyboardInteractiveInput,
} from "@bigbud/contracts/server/server.sshKeyboardInteractive";

import { sshRpcFailure } from "../ssh/sshErrorDetails.ts";
import { stepKeyboardInteractiveLogin } from "../ssh/sshOwnerProductionKeyboardInteractive.ts";
import { withProductionTarget } from "../ssh/sshOwnerProductionPicker.ts";

const reasons = {
  credentialRejected: "rejected",
  credentialAttemptsExhausted: "exhausted",
  keyboardInteractivePromptExpired: "expired",
  keyboardInteractivePromptLimit: "tooManyPrompts",
} as const;

/**
 * A refused login keeps its typed reason; the web shows the message (naming the host itself)
 * and re-prompts on it. The message is value-free: it reaches traces and logs.
 */
export function keyboardInteractiveFailure(cause: unknown, target?: string) {
  const code = (cause as { readonly code?: unknown } | undefined)?.code;
  const reason =
    typeof code === "string" && Object.hasOwn(reasons, code)
      ? reasons[code as keyof typeof reasons]
      : "unavailable";
  // A host-key challenge (the login needs the host trusted first) travels as `ssh`.
  const failure = sshRpcFailure(cause, "The SSH owner could not complete this login.", target);
  const message =
    reason === "rejected"
      ? `The SSH login for ${SSH_HOST_PHRASE} was not accepted.`
      : failure.message;
  return new ServerSshKeyboardInteractiveError({
    message,
    reason,
    ...(failure.ssh === undefined ? {} : { ssh: failure.ssh }),
    cause: failure.cause,
  });
}

/**
 * U26 keyboard-interactive login: every server prompt is relayed to the app and each answer is
 * handed once to the Rust owner over that prompt's private socket (v1.keyboard_interactive.proto).
 */
export const sshKeyboardInteractiveEffect = Effect.fn("sshKeyboardInteractiveEffect")(
  (input: ServerSshKeyboardInteractiveInput) =>
    Effect.tryPromise({
      try: () =>
        withProductionTarget(input.executionTargetId, (target) =>
          stepKeyboardInteractiveLogin(target, input),
        ),
      catch: (cause) => keyboardInteractiveFailure(cause, input.executionTargetId),
    }).pipe(
      // Value-free: the action, typed reason and owner code only, never a prompt or answer.
      Effect.tapError((error) =>
        Effect.logWarning("ssh keyboard-interactive login step failed", {
          action: input.action,
          reason: error.reason,
          ownerCode: ownerCode(error.cause),
        }),
      ),
    ),
);

function ownerCode(cause: unknown): string {
  const code = (cause as { readonly code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : "none";
}
