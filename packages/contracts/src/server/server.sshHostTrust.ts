import { Schema } from "effect";

import { ExecutionTargetId, TrimmedNonEmptyString } from "../core/baseSchemas";

export const SshHostTrustChallenge = Schema.Struct({
  challengeId: TrimmedNonEmptyString,
  host: TrimmedNonEmptyString,
  keyType: TrimmedNonEmptyString,
  fingerprint: TrimmedNonEmptyString,
  /** U27: the route leg this key belongs to (1-based; the destination is last). */
  jumpLeg: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }))),
  /** U27: legs in the route (jump hosts plus the destination). */
  jumpLegs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 5 }))),
});
export type SshHostTrustChallenge = typeof SshHostTrustChallenge.Type;

export const ServerTrustSshHostInput = Schema.Struct({
  executionTargetId: ExecutionTargetId,
  challengeId: TrimmedNonEmptyString,
  cancel: Schema.optional(Schema.Literal(true)),
});
export type ServerTrustSshHostInput = typeof ServerTrustSshHostInput.Type;

export const ServerTrustSshHostResult = Schema.Struct({ message: TrimmedNonEmptyString });
export type ServerTrustSshHostResult = typeof ServerTrustSshHostResult.Type;

export class ServerTrustSshHostError extends Schema.TaggedErrorClass<ServerTrustSshHostError>()(
  "ServerTrustSshHostError",
  { message: TrimmedNonEmptyString, cause: Schema.optional(Schema.Defect) },
) {}
