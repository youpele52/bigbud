import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AcknowledgeMetadataWarningInput,
  ClaimMetadataWarningsInput,
  ClaimTextGenerationFallbacksResult,
  ClaimMetadataWarningsResult,
  METADATA_WARNING_WS_METHODS,
  MetadataWarningDeliveryError,
  RecentSuccessfulModelResult,
} from "./metadataWarnings";

export const WsServerClaimMetadataWarningsRpc = Rpc.make(METADATA_WARNING_WS_METHODS.claim, {
  payload: ClaimMetadataWarningsInput,
  success: ClaimMetadataWarningsResult,
  error: MetadataWarningDeliveryError,
});

export const WsServerAcknowledgeMetadataWarningRpc = Rpc.make(
  METADATA_WARNING_WS_METHODS.acknowledge,
  {
    payload: AcknowledgeMetadataWarningInput,
    success: Schema.Boolean,
    error: MetadataWarningDeliveryError,
  },
);

export const WsServerClaimTextGenerationFallbacksRpc = Rpc.make(
  METADATA_WARNING_WS_METHODS.claimFallbacks,
  { success: ClaimTextGenerationFallbacksResult },
);

export const WsServerGetRecentSuccessfulModelRpc = Rpc.make(
  METADATA_WARNING_WS_METHODS.recentModel,
  { success: RecentSuccessfulModelResult },
);
