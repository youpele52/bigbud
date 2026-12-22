import { Schema } from "effect";

import { ExecutionTargetId, TrimmedNonEmptyString } from "../core/baseSchemas";

/**
 * "On the remote host" provider availability for the remote workspace dialog. The SSH owner
 * runs each provider's bounded `--version` on the exact target (the production `probe_provider`
 * verb); nothing is installed, started or signed in.
 */
export const RemoteHostProviderKind = Schema.Literals(["codex", "pi", "ohMyPi"]);
export type RemoteHostProviderKind = typeof RemoteHostProviderKind.Type;

export const ServerProbeRemoteHostProvidersInput = Schema.Struct({
  executionTargetId: ExecutionTargetId,
  /** Absolute remote folder the provider would run in; the target guard re-checks it. */
  cwd: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});
export type ServerProbeRemoteHostProvidersInput = typeof ServerProbeRemoteHostProvidersInput.Type;

export const RemoteHostProviderAvailability = Schema.Struct({
  provider: RemoteHostProviderKind,
  /** `unavailable`: bigbud could not check (owner, trust, connection or folder refused). */
  status: Schema.Literals(["available", "not-installed", "unavailable"]),
  version: Schema.optional(TrimmedNonEmptyString),
  message: TrimmedNonEmptyString,
});
export type RemoteHostProviderAvailability = typeof RemoteHostProviderAvailability.Type;

export const ServerProbeRemoteHostProvidersResult = Schema.Struct({
  providers: Schema.Array(RemoteHostProviderAvailability),
});
export type ServerProbeRemoteHostProvidersResult = typeof ServerProbeRemoteHostProvidersResult.Type;

export class ServerProbeRemoteHostProvidersError extends Schema.TaggedError<ServerProbeRemoteHostProvidersError>()(
  "ServerProbeRemoteHostProvidersError",
  { message: TrimmedNonEmptyString, cause: Schema.optional(Schema.Defect()) },
) {}

export interface RemoteHostProvidersNativeApi {
  readonly probeRemoteHostProviders: (
    input: ServerProbeRemoteHostProvidersInput,
  ) => Promise<ServerProbeRemoteHostProvidersResult>;
}
