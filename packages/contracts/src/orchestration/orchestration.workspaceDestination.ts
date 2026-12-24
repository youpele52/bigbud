import { Schema } from "effect";
import {
  ExecutionTargetId,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../core/baseSchemas";

export const WorkspaceDestinationOwner = Schema.Struct({
  backendId: TrimmedNonEmptyString,
  executionTargetId: ExecutionTargetId,
  hostIdentity: TrimmedNonEmptyString,
  accountIdentity: TrimmedNonEmptyString,
  platform: Schema.Literals(["linux", "darwin", "win32"]),
  bindingRevision: PositiveInt,
});
export type WorkspaceDestinationOwner = typeof WorkspaceDestinationOwner.Type;

export const WorkspaceDestinationScope = Schema.Literals(["file", "subtree"]);
export type WorkspaceDestinationScope = typeof WorkspaceDestinationScope.Type;

export const WorkspaceDestinationMetadata = Schema.Struct({
  owner: WorkspaceDestinationOwner,
  canonicalRoot: Schema.NonEmptyString,
  rootIdentity: TrimmedNonEmptyString,
  suffix: Schema.Array(Schema.NonEmptyString),
  leafIdentity: Schema.NullOr(TrimmedNonEmptyString),
  scope: WorkspaceDestinationScope,
});
export type WorkspaceDestinationMetadata = typeof WorkspaceDestinationMetadata.Type;

/** A metadata snapshot, never a lease, permission or task grant. */
export const WorkspaceDestination = Schema.Struct({
  ...WorkspaceDestinationMetadata.fields,
  id: TrimmedNonEmptyString.pipe(Schema.brand("WorkspaceDestinationId")),
  revision: PositiveInt,
  projectId: Schema.optional(ProjectId),
  worktreePath: Schema.optional(Schema.NonEmptyString),
});
export type WorkspaceDestination = typeof WorkspaceDestination.Type;

export const WorkspaceDestinationCandidate = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
  executionTargetId: ExecutionTargetId,
  workspaceRoot: Schema.NullOr(Schema.String),
  status: Schema.Literals(["available", "offline", "untrusted", "unavailable"]),
});
export type WorkspaceDestinationCandidate = typeof WorkspaceDestinationCandidate.Type;

export const WorkspaceDestinationResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("resolved"), destination: WorkspaceDestination }),
  Schema.Struct({
    status: Schema.Literal("candidates"),
    candidates: Schema.Array(WorkspaceDestinationCandidate),
    truncated: Schema.Boolean,
  }),
  Schema.Struct({ status: Schema.Literals(["offline", "untrusted", "unavailable"]) }),
]);
export type WorkspaceDestinationResult = typeof WorkspaceDestinationResult.Type;
