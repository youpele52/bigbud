import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, ThreadId, TrimmedNonEmptyString } from "../core/baseSchemas";
import { WorkspaceReference } from "./orchestration.attachments";

const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const Path = TrimmedNonEmptyString.check(Schema.isMaxLength(4096));
export const WorkspaceReferenceEntry = Schema.Struct({
  workspace: WorkspaceReference,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  path: Path,
  entryKind: Schema.Literals(["file", "directory"]),
});
export type WorkspaceReferenceEntry = typeof WorkspaceReferenceEntry.Type;
export const WorkspaceAccessGet = Schema.Struct({ threadId: ThreadId });
export type WorkspaceAccessGet = typeof WorkspaceAccessGet.Type;
export const WorkspaceAccessRevoke = Schema.Struct({
  ...WorkspaceAccessGet.fields,
  taskId: Id,
  revision: PositiveInt,
});
export type WorkspaceAccessRevoke = typeof WorkspaceAccessRevoke.Type;
export const WorkspaceAccessAnswer = Schema.Struct({
  ...WorkspaceAccessRevoke.fields,
  questionId: Id,
  optionId: Id,
});
export type WorkspaceAccessAnswer = typeof WorkspaceAccessAnswer.Type;
const Target = Schema.Struct({ hostIdentity: Id, path: Path, operation: Id });
const Question = Schema.Struct({
  questionId: Id,
  prompt: TrimmedNonEmptyString,
  options: Schema.Array(Schema.Struct({ ...Target.fields, optionId: Id })),
});
const Task = Schema.Struct({
  ...WorkspaceAccessRevoke.fields,
  status: Schema.Literals(["pending", "active", "waiting", "suspended"]),
  grants: Schema.Array(
    Schema.Struct({ ...Target.fields, scope: Schema.Literals(["file", "subtree"]) }),
  ),
  question: Schema.optional(Question),
});
const Activity = Schema.Struct({
  ...Target.fields,
  invocationId: Id,
  progress: Schema.optional(Schema.Struct({ bytes: NonNegativeInt, total: NonNegativeInt })),
  status: Schema.Literals([
    "reserved",
    "dispatched",
    "succeeded",
    "failed",
    "unknown",
    "revoked",
    "conflict",
    "unavailable",
  ]),
});
export const WorkspaceProposal = Schema.Struct({
  hostIdentity: Id,
  path: Path,
  version: Id,
  original: Schema.String.check(Schema.isMaxLength(131072)),
  replacement: Schema.String.check(Schema.isMaxLength(131072)),
});
export type WorkspaceProposal = typeof WorkspaceProposal.Type;
export const WorkspaceAccessSnapshot = Schema.Struct({
  proposal: Schema.optional(WorkspaceProposal),
  proposals: Schema.optional(
    Schema.Array(Schema.Struct({ ...WorkspaceProposal.fields, destinationId: Id })).check(
      Schema.isMaxLength(16),
    ),
  ),
  ...WorkspaceAccessGet.fields,
  task: Schema.NullOr(Task),
  activities: Schema.Array(Activity),
  references: Schema.optional(Schema.Array(WorkspaceReferenceEntry)),
});
export type WorkspaceAccessSnapshot = typeof WorkspaceAccessSnapshot.Type;
