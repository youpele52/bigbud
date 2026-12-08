import { Schema } from "effect";

import { ExecutionTargetId, TrimmedNonEmptyString } from "../core/baseSchemas";
import { SshErrorInfo } from "./server.sshErrorDetails";

/**
 * U26 keyboard-interactive SSH login through the Rust owner. `begin` starts the login, each
 * `answer` sends one prompt's answer (used once by the owner, never cached), `cancel` ends it.
 * The server relays every prompt the SSH server asks; `echo` is false (masked entry) unless the
 * owner observed the server's echo flag.
 */
const Round = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }));

export const ServerSshKeyboardInteractiveInput = Schema.Union([
  Schema.Struct({ executionTargetId: ExecutionTargetId, action: Schema.Literal("begin") }),
  Schema.Struct({
    executionTargetId: ExecutionTargetId,
    action: Schema.Literal("answer"),
    round: Round,
    answer: Schema.String.check(Schema.isMaxLength(511)),
  }),
  Schema.Struct({ executionTargetId: ExecutionTargetId, action: Schema.Literal("cancel") }),
]);
export type ServerSshKeyboardInteractiveInput = typeof ServerSshKeyboardInteractiveInput.Type;

export const SshKeyboardInteractivePrompt = Schema.Struct({
  round: Round,
  name: Schema.String,
  instruction: Schema.String,
  prompt: TrimmedNonEmptyString,
  echo: Schema.Boolean,
  attemptsRemaining: Schema.Int,
  answerDeadlineMs: Schema.Int,
});
export type SshKeyboardInteractivePrompt = typeof SshKeyboardInteractivePrompt.Type;

export const ServerSshKeyboardInteractiveResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("prompt"), prompt: SshKeyboardInteractivePrompt }),
  Schema.Struct({ status: Schema.Literal("unlocked"), message: TrimmedNonEmptyString }),
  Schema.Struct({ status: Schema.Literal("cancelled") }),
]);
export type ServerSshKeyboardInteractiveResult = typeof ServerSshKeyboardInteractiveResult.Type;

/** `rejected` and `exhausted` follow a refused login; `expired` a prompt left unanswered. */
export const SshKeyboardInteractiveFailure = Schema.Literals([
  "rejected",
  "exhausted",
  "expired",
  "tooManyPrompts",
  "unavailable",
]);

export class ServerSshKeyboardInteractiveError extends Schema.TaggedErrorClass<ServerSshKeyboardInteractiveError>()(
  "ServerSshKeyboardInteractiveError",
  {
    message: TrimmedNonEmptyString,
    reason: SshKeyboardInteractiveFailure,
    /** The SSH failure's typed reason and details (a host-key challenge to approve first). */
    ssh: Schema.optional(SshErrorInfo),
    cause: Schema.optional(Schema.Defect),
  },
) {}
