import { Schema } from "effect";
import { ExecutionTargetId } from "../core/baseSchemas";
import { SshErrorInfo } from "../server/server.sshErrorDetails";

export class GitCommandError extends Schema.TaggedErrorClass<GitCommandError>()("GitCommandError", {
  operation: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  detail: Schema.String,
  /** SSH reason and specifics when an SSH failure caused it; the message stays value-free. */
  ssh: Schema.optional(SshErrorInfo),
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    return `Git command failed in ${this.operation}: ${this.command} (${this.cwd}) - ${this.detail}`;
  }
}

export class GitExecutionTargetError extends Schema.TaggedErrorClass<GitExecutionTargetError>()(
  "GitExecutionTargetError",
  {
    operation: Schema.String,
    executionTargetId: ExecutionTargetId,
    detail: Schema.String,
    /** SSH reason and specifics when an SSH failure caused it; the message stays value-free. */
    ssh: Schema.optional(SshErrorInfo),
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    // Value-free (it reaches traces): the target id stays on the error's field.
    return `Git execution target failed in ${this.operation}: ${this.detail}`;
  }
}

export class GitHubCliError extends Schema.TaggedErrorClass<GitHubCliError>()("GitHubCliError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    return `GitHub CLI failed in ${this.operation}: ${this.detail}`;
  }
}

export class TextGenerationError extends Schema.TaggedErrorClass<TextGenerationError>()(
  "TextGenerationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    kind: Schema.optional(Schema.Literals(["invalid-input", "cancelled", "provider", "uncertain"])),
    uncertaintyId: Schema.optional(Schema.String),
    /** Metadata recovery counts only definitive, actually dispatched failures. */
    metadataOutcome: Schema.optional(
      Schema.Literals(["failed", "unavailable", "cancelled", "uncertain"]),
    ),
    cause: Schema.optional(Schema.Defect),
  },
) {
  override get message(): string {
    return `Text generation failed in ${this.operation}: ${this.detail}`;
  }
}

export class GitManagerError extends Schema.TaggedErrorClass<GitManagerError>()("GitManagerError", {
  operation: Schema.String,
  detail: Schema.String,
  /** SSH reason and specifics when an SSH failure caused it; the message stays value-free. */
  ssh: Schema.optional(SshErrorInfo),
  cause: Schema.optional(Schema.Defect),
}) {
  override get message(): string {
    return `Git manager failed in ${this.operation}: ${this.detail}`;
  }
}

export const GitServiceError = Schema.Union([GitCommandError, GitExecutionTargetError]);
export type GitServiceError = typeof GitServiceError.Type;

export const GitManagerServiceError = Schema.Union([
  GitManagerError,
  GitCommandError,
  GitExecutionTargetError,
  GitHubCliError,
  TextGenerationError,
]);
export type GitManagerServiceError = typeof GitManagerServiceError.Type;
