import { Schema } from "effect";

import { ExecutionTargetId, TrimmedNonEmptyString } from "../core/baseSchemas";

/**
 * U27 step 4: a command an SSH alias's config runs (an "other" `ProxyCommand` or an applicable
 * `Match exec`) that the SSH owner runs only once the user approves exactly this text,
 * executable path and SHA-256 digest.
 */
export const SshProxyApprovalChallenge = Schema.Struct({
  challengeId: TrimmedNonEmptyString,
  kind: Schema.Literals(["proxy-command", "match-exec"]),
  commandText: TrimmedNonEmptyString,
  executablePath: TrimmedNonEmptyString,
  executableSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  /** An earlier approval of the same text named another executable or digest. */
  changed: Schema.Boolean,
});
export type SshProxyApprovalChallenge = typeof SshProxyApprovalChallenge.Type;

export const ServerApproveSshProxyCommandInput = Schema.Struct({
  executionTargetId: ExecutionTargetId,
  challengeId: TrimmedNonEmptyString,
  cancel: Schema.optional(Schema.Literal(true)),
});
export type ServerApproveSshProxyCommandInput = typeof ServerApproveSshProxyCommandInput.Type;

export const ServerApproveSshProxyCommandResult = Schema.Struct({
  message: TrimmedNonEmptyString,
});
export type ServerApproveSshProxyCommandResult = typeof ServerApproveSshProxyCommandResult.Type;

export class ServerApproveSshProxyCommandError extends Schema.TaggedErrorClass<ServerApproveSshProxyCommandError>()(
  "ServerApproveSshProxyCommandError",
  { message: TrimmedNonEmptyString, cause: Schema.optional(Schema.Defect) },
) {}
