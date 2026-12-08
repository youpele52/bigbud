import { Schema } from "effect";
import { ExecutionTargetId } from "../core/baseSchemas";

/** A verified UI snapshot; the server must revalidate every field before dispatch. */
export const NextTurnWorkspace = Schema.Struct({
  cwd: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_384)),
  name: Schema.String.check(Schema.isMaxLength(1_024)),
  branch: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_024))),
  repository: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_384)),
  identity: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_024)),
  executionTargetId: ExecutionTargetId,
});
export type NextTurnWorkspace = typeof NextTurnWorkspace.Type;
