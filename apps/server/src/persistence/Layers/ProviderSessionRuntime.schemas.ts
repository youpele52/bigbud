import { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import { ThreadId } from "@bigbud/contracts";
import { Schema, Struct } from "effect";
import { ProviderSessionRuntime } from "../Services/ProviderSessionRuntime.ts";
export const ProviderSessionRuntimeDbRowSchema = ProviderSessionRuntime.mapFields(
  Struct.assign({
    providerModeSelection: Schema.optional(
      Schema.NullOr(Schema.fromJsonString(ProviderModeSelection)),
    ),
    resumeCursor: Schema.NullOr(Schema.fromJsonString(Schema.Unknown)),
    runtimePayload: Schema.NullOr(Schema.fromJsonString(Schema.Unknown)),
  }),
);

export const decodeRuntime = Schema.decodeUnknownEffect(ProviderSessionRuntime);

export const GetRuntimeRequestSchema = Schema.Struct({
  threadId: ThreadId,
});

export const DeleteRuntimeRequestSchema = GetRuntimeRequestSchema;
export const ListRuntimeHotRequestSchema = Schema.Struct({
  recentSince: Schema.String,
  limit: Schema.Int,
});
export const ListRuntimeAuditRequestSchema = Schema.Struct({
  cursorLastSeenAt: Schema.NullOr(Schema.String),
  cursorThreadId: Schema.NullOr(ThreadId),
  limit: Schema.Int,
});
