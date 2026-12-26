import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../core/baseSchemas";
import { ModelSelection } from "../orchestration/orchestration.provider";
import { MetadataGenerationWarning } from "../orchestration/orchestration.metadataGeneration";

export const METADATA_WARNING_CLAIM_MS = 60_000;

export const METADATA_WARNING_WS_METHODS = {
  claim: "server.claimMetadataWarnings",
  acknowledge: "server.acknowledgeMetadataWarning",
  claimFallbacks: "server.claimTextGenerationFallbacks",
  recentModel: "server.getRecentSuccessfulModel",
} as const;

/**
 * The set text generation model failed and an internal operation succeeded with a fallback
 * model instead. The setting is unchanged; the user is asked to update it.
 */
export const TextGenerationFallbackNotice = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  failed: ModelSelection,
  used: ModelSelection,
  createdAt: IsoDateTime,
});
export type TextGenerationFallbackNotice = typeof TextGenerationFallbackNotice.Type;
/** Claiming removes the notices, so only one window shows each. */
export const ClaimTextGenerationFallbacksResult = Schema.Array(TextGenerationFallbackNotice).check(
  Schema.isMaxLength(10),
);
export type ClaimTextGenerationFallbacksResult = typeof ClaimTextGenerationFallbacksResult.Type;

/** What "Automatic" text generation currently means; null until any chat has succeeded. */
export const RecentSuccessfulModelResult = Schema.NullOr(ModelSelection);
export type RecentSuccessfulModelResult = typeof RecentSuccessfulModelResult.Type;

/** A renderer-lifetime identity, retained across reconnects but not shared by windows. */
export const ClaimMetadataWarningsInput = Schema.Struct({
  clientId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type ClaimMetadataWarningsInput = typeof ClaimMetadataWarningsInput.Type;
export const ClaimMetadataWarningsResult = Schema.Array(MetadataGenerationWarning).check(
  Schema.isMaxLength(10),
);
export type ClaimMetadataWarningsResult = typeof ClaimMetadataWarningsResult.Type;

export const AcknowledgeMetadataWarningInput = Schema.Struct({
  ...ClaimMetadataWarningsInput.fields,
  warningId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type AcknowledgeMetadataWarningInput = typeof AcknowledgeMetadataWarningInput.Type;

export class MetadataWarningDeliveryError extends Schema.TaggedError<MetadataWarningDeliveryError>()(
  "MetadataWarningDeliveryError",
  {
    code: Schema.Literals(["unavailable", "failed"]),
    message: TrimmedNonEmptyString,
  },
) {}

export interface MetadataWarningsNativeApi {
  readonly claimMetadataWarnings: (
    input: ClaimMetadataWarningsInput,
  ) => Promise<ClaimMetadataWarningsResult>;
  readonly acknowledgeMetadataWarning: (input: AcknowledgeMetadataWarningInput) => Promise<boolean>;
  readonly claimTextGenerationFallbacks: () => Promise<ClaimTextGenerationFallbacksResult>;
  readonly getRecentSuccessfulModel: () => Promise<RecentSuccessfulModelResult>;
}
