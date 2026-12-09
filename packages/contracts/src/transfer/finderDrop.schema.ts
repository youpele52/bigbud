import { Schema } from "effect";
import { TransferId } from "./transfer.schema";

/** A short-lived desktop-main proof that a verified Finder file promise was published. */
export const FinderDropReceipt = Schema.Struct({
  transferId: TransferId,
  publishedPath: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  stageRoot: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  destinationPath: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  grantNonce128: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/)),
  issuedAtUnixMs: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
  nonce128: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/)),
  mac: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type FinderDropReceipt = typeof FinderDropReceipt.Type;
